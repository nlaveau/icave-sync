// Purchases: which iCave bottles came from Chais d'œuvre, and what PLOC still has to note about them. Exposed as globalThis.IcaveBuys.
(() => {
    const S = globalThis.IcaveSync, URL_MOVES = "https://icave.eu/mes-mouvements";
    const isShop = text => /\bchais ?d ?oeuvre\b/.test(S.norm(text));
    const dayOf = d => { d = new Date(d); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const noon = day => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d, 12); };
    const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);

    /** Deposits that are finished and whose comment names the shop: [{ id, day }]. Comments can hold door codes, so they are not kept. */
    function shopDeposits(rows) {
        return rows.filter(r => r.type === "depot" && r.status === "finalise" && isShop(S.decode(r.comment))).map(r => {
            const day = String(r.date_add).match(/^\d{4}-\d\d-\d\d/)?.[0];
            if (!r.id || !day) throw new Error("iCave: a movement has no number or no date.");
            return { id: String(r.id), day };
        });
    }
    /** Wines of one deposit: [{ tag, qty }]. */
    function readDetails(rows) {
        return rows.map(r => {
            const qty = Number(S.decode(r.total_bouteille)), liters = S.volume(S.decode(r.contenance_html)), year = S.decode(r.millesime);
            if (!r.nom_html || !Number.isInteger(qty) || qty < 1 || liters === null) throw new Error("iCave: a deposit cannot be read.");
            return { tag: S.tagOf(S.decode(r.nom_html), /^(19|20)\d\d$/.test(year) ? +year : null, liters), qty };
        });
    }
    /**
     * Reads the shop's deposits. `send` = signed-in request. A finished deposit does not change, so `cache` = { id: wines } keeps
     * those already read. Returns { deposits: [{ id, day, wines }], unread }.
     */
    async function readDeposits(send, cache, progress = () => {}, pause = ms => new Promise(r => setTimeout(r, ms))) {
        const headers = { "X-Requested-With": "XMLHttpRequest" }, json = res => { try { return JSON.parse(res?.body); } catch { return null; } }, rows = new Map();
        for (let offset = 0, total = 1; offset < total; offset += 100) {
            const page = json(await send({ url: `${URL_MOVES}?action=get_movements&ajax=1&search=&sort=id&order=desc&offset=${offset}&limit=100`, method: "GET", headers }));
            if (!Array.isArray(page?.rows) || page.error || !Number.isInteger(Number(page.total))) throw new Error("the list of movements could not be read");
            for (const r of page.rows) rows.set(String(r.id), r);
            total = Number(page.total);
        }
        const deposits = []; let unread = 0;
        const wanted = shopDeposits([...rows.values()]);
        for (const [i, d] of wanted.entries()) {
            if (!cache[d.id]) {
                progress(`Reading iCave deposits: ${i + 1} of ${wanted.length}…`);
                for (const ms of [0, 3000]) {
                    await pause(ms);
                    const answer = json(await send({ url: URL_MOVES, method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ id: d.id, action: "see_movement_details", ajax: "true" }).toString() }));
                    try { if (answer?.data?.length) { cache[d.id] = readDetails(answer.data); break; } } catch { /* counted as unread */ }
                }
            }
            if (cache[d.id]) deposits.push({ ...d, wines: cache[d.id] }); else { unread++; if (unread >= 3 && !deposits.length) throw new Error("the deposits could not be opened"); }
        }
        return { deposits, unread };
    }

    /** What the shop delivered of the wines now called `tags`: [{ id, day, qty }], oldest first. */
    const deliveries = (tags, deposits) => deposits.map(d => ({ id: d.id, day: d.day, qty: sum(d.wines.filter(w => tags.includes(w.tag)), w => w.qty) })).filter(d => d.qty).sort((a, b) => a.day < b.day ? -1 : 1);

    /**
     * What to note for one wine, so that the bottles delivered by the shop have a purchase from it. Only bottles that no other
     * purchase explains are used, so the stock stays right: `give` = purchases without supplier that get the shop, `add` = new ones.
     * `left` = bottles in iCave that PLOC says were bought elsewhere.
     */
    function missing({ bottles, inside }, orders, shops, delivered) {
        const bought = orders.filter(o => o.purchases > 0), ours = bought.filter(o => shops.has(o.vendorId)), have = sum(ours, o => o.purchases);
        let need = Math.max(0, sum(delivered, d => d.qty) - have);
        // Deliveries already noted: each purchase takes the closest one.
        const open = delivered.map(d => ({ ...d })), gap = (o, d) => o.date ? Math.abs(noon(dayOf(o.date)) - noon(d.day)) : Infinity;
        for (const o of ours) for (let n = o.purchases; n > 0;) { const d = open.filter(d => d.qty).sort((a, b) => gap(o, a) - gap(o, b))[0]; if (!d) break; const k = Math.min(n, d.qty); n -= k; d.qty -= k; }
        const take = n => { const parts = []; for (const d of [...open].reverse()) { const k = Math.min(n, d.qty); if (k > 0) { parts.push({ day: d.day, id: d.id, qty: k }); d.qty -= k; n -= k; } } return parts; };   // latest first: older bottles are likely gone
        const give = [], add = [];
        for (const o of bought.filter(o => !o.vendorId)) if (o.purchases <= need) { need -= o.purchases; give.push({ order: o.id, qty: o.purchases, ...(({ day, id }) => ({ day, id }))(take(o.purchases)[0]) }); }
        const loose = Math.max(0, bottles - sum(orders, o => (o.purchases || 0) - (o.consumptions || 0))), n = Math.min(need, loose);
        if (n) add.push(...take(n));
        const noted = have + sum(give, g => g.qty) + n;
        return { give, add, left: Math.max(0, Math.min(inside, sum(delivered, d => d.qty)) - noted) };
    }

    /** Price of the shop for this iCave wine, among search results. null when there is none, or when it is not certain. */
    function shopPrice(entry, products) {
        const P = globalThis.ChaisPrices, read = products.map(p => P.readProduct({ ...p, body_html: p.body_html || p.body, variants: [{ price: p.price, compare_at_price: p.compare_at_price_max ?? p.compare_at_price }] })).filter(Boolean);
        const list = P.candidates({ name: `${entry.appellation} ${entry.cuvee}`, owner: entry.producer.replace(/\(.*?\)/g, ""), appellation: entry.appellation, color: entry.color, vintage: entry.vintage, volume: entry.volume }, read);
        return P.sure(list) ? list[0].price : null;
    }

    /**
     * Writes the purchases, then the estimates. items = [{ id, inside, delivered, price }]. What is missing is worked out again from PLOC,
     * so a second run writes nothing twice. The stock found before is the stock left after: `pending` = { id: { stock, qty } } remembers it
     * during a write, and is kept with onPending, so that a run stopped in between is put right by the next one.
     */
    async function apply(sdk, K, items, progress = () => {}, pending = {}, onPending = async () => {}) {
        for (const [id, { stock, qty }] of Object.entries(pending)) {
            const w = await sdk.cellar.wine.get(id);
            // Only the exact double count is undone: any other number is a change made by the user.
            if (w && (w.bottles || 0) === stock + qty) { w.bottles = stock; await w.save(); if (((await sdk.cellar.wine.get(id)).bottles || 0) !== stock) throw new Error(`PLOC did not save the stock of "${w.name}" (${stock} expected).`); }
            delete pending[id]; await onPending(pending);
        }
        const all = async name => (await sdk.cellar[name].getAll()).toArray(), done = { purchases: 0, estimates: 0 };
        const vendors = (await all("vendor")).filter(v => isShop(v.name)), shops = new Set(vendors.map(v => v.id));
        const past = (await all("order")).filter(o => o.currency && shops.has(o.vendorId)).at(-1), currency = past?.currency || "EUR";
        let vendorId = past?.vendorId || vendors[0]?.id;
        for (const [i, { id, inside, delivered, price }] of items.entries()) {
            progress(`Noting purchases: ${i + 1} of ${items.length}…`);
            const fresh = async () => { const w = await sdk.cellar.wine.get(id); if (!w) throw new Error("A wine is no longer in PLOC."); return w; };
            let wine = await fresh(); const stock = wine.bottles || 0, mine = async () => (await all("order")).filter(o => o.wineId === id);
            const { give, add } = missing({ bottles: stock, inside }, await mine(), shops, delivered);
            if (give.length + add.length && !vendorId) { const v = new K.Vendor({ name: "Chais d'œuvre" }); await v.save(); vendorId = v.id; if (!vendorId) throw new Error("PLOC did not create the supplier."); shops.add(vendorId); }
            const bought = async () => sum((await mine()).filter(o => o.purchases > 0 && shops.has(o.vendorId)), o => o.purchases);
            for (const step of [...give, ...add]) {
                const before = await bought(), order = step.order ? (await mine()).find(o => o.id === step.order) : new K.Order({ purchases: step.qty, consumptions: 0 });
                // The day of a delivery is the latest possible day of purchase: an earlier one, typed by hand, is better.
                if (!order.date || dayOf(order.date) > step.day) order.date = noon(step.day);
                Object.assign(order, { vendor: vendorId, wine: id, currency: order.currency || currency, comments: [order.comments, `iCave deposit ${step.id}`].filter(Boolean).join("\n") });
                pending[id] = { stock, qty: step.qty }; await onPending(pending);
                let failure = null; try { await order.save(); } catch (e) { failure = e; }
                if (await bought() !== before + step.qty) throw new Error(`PLOC did not save a purchase of "${wine.name}"${failure ? ` (${failure.message})` : ""}.`);
                done.purchases++;
                // PLOC may count a new purchase as new bottles, but these are already there.
                wine = await fresh();
                if ((wine.bottles || 0) !== stock) { wine.bottles = stock; await wine.save(); wine = await fresh(); }
                if ((wine.bottles || 0) !== stock) throw new Error(`The purchase of "${wine.name}" is saved, but its stock is ${wine.bottles || 0} instead of ${stock}. Correct it in PLOC.`);
                delete pending[id]; await onPending(pending);
            }
            if (price && !wine.estimatePrice) {
                wine.estimatePrice = price; await wine.save();
                if ((await fresh()).estimatePrice !== price) throw new Error(`PLOC did not save the estimate of "${wine.name}".`);
                done.estimates++;
            }
        }
        return done;
    }

    globalThis.IcaveBuys = { isShop, dayOf, shopDeposits, readDetails, readDeposits, deliveries, missing, shopPrice, apply };
})();
