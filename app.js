(() => {
    const S = globalThis.IcaveSync, B = globalThis.IcaveBuys, G = globalThis.IcaveGrapes, demo = globalThis.IcaveDemo, api = demo ? demo.sdk : sdk;
    const $ = id => document.getElementById(id), LINKS = "icave-sync.links", RACK = "icave-sync.rack", DEPOSITS = "icave-sync.deposits", PENDING = "icave-sync.pending", GRAPES = "icave-sync.grapes";
    const wait = ms => new Promise(r => setTimeout(r, ms));
    let cellar, lines = [], links = {}, ready = null, moves = null, movesNote = "";      // lines = [{ entry, options, choice, sure }]

    const say = (text, bad) => { $("status").textContent = text; $("status").classList.toggle("warn", !!bad); };
    const show = id => { for (const s of ["start", "review", "preview", "done"]) $(s).hidden = s !== id; scrollTo(0, 0); };
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
    /** Runs one action at a time, and shows its error. */
    async function run(action) {
        const buttons = [...document.querySelectorAll("button")];
        buttons.forEach(b => b.disabled = true);
        try { await action(); }
        catch (e) { say(e.code === "PERMISSION_DENIED" ? "PLOC did not allow this. Nothing more was changed." : e.message || String(e), true); scrollTo(0, 0); }
        finally { buttons.forEach(b => b.disabled = false); }
    }

    // ---------- chaisdoeuvre.fr ----------
    /** Search results. One request at a time, slower when the site asks for it. */
    async function search(text) {
        const url = "https://www.chaisdoeuvre.fr/search/suggest.json?" + new URLSearchParams({ q: text, "resources[type]": "product", "resources[limit]": "10" });
        for (const pause of [0, 5000, 15000]) {
            await wait(pause);
            const res = await api.network.request(url);
            await wait(600);
            if (res?.status === 200) return JSON.parse(res.body).resources.results.products;
            if (res?.status !== 429) break;
        }
        throw new Error("no answer");
    }
    async function findSheets(e) {
        if (demo) return [];
        const seen = new Map();
        for (const text of [`${e.producer} ${e.cuvee || e.appellation}`, `${e.appellation} ${e.cuvee} ${e.producer}`]) {
            for (const p of await search(`${text} ${e.vintage || ""}`.trim())) seen.set(p.handle, p);
            const ranked = S.rankSheets(e, [...seen.values()]);
            if (S.goodSheet(ranked)?.vintage === e.vintage) return ranked;
        }
        return S.rankSheets(e, [...seen.values()]);
    }

    // ---------- PLOC ----------
    const bookOfGrapes = (wines, grapes) => { const style = G.styleOf(wines, grapes); return { style, book: G.bookOf(style, grapes), sample: wines.map(w => w.grapes).filter(Boolean).sort((a, b) => b.length - a.length)[0] || "" }; };
    async function loadCellar() {
        const all = async name => (await api.cellar[name].getAll()).toArray();
        const wines = await all("wine");                    // alone first: this is what asks for the permission
        const [owners, racks, formats, colors, countries, regions, appellations, orders, vendors, grapes] = await Promise.all(["owner", "rack", "bottleFormat", "color", "country", "region", "appellation", "order", "vendor", "grape"].map(all));
        const name = (list, id) => list.find(x => x.id === id)?.name || "";
        cellar = {
            racks, orders, grapes: bookOfGrapes(wines, grapes), shops: new Set(vendors.filter(v => B.isShop(v.name)).map(v => v.id)), lists: { owners, formats, colors, countries, regions, appellations },
            wines: wines.map(w => ({ id: w.id, name: w.name || "", cuvee: w.cuvee, vintage: w.vintage || null, bottles: w.bottles || 0, estimate: w.estimatePrice || 0, grapes: w.grapes || "", comments: w.comments, owner: name(owners, w.ownerId), appellation: name(appellations, w.appellationId), volume: formats.find(f => f.id === w.bottleFormatId)?.volume }))
        };
    }
    const wineOf = id => cellar.wines.find(w => w.id === id);
    const label = w => [w.name, w.owner || w.producer, w.vintage].filter(Boolean).join(" · ");

    async function review(entries) {
        if (!entries.length) throw new Error("Your iCave account shows no bottles. Nothing was changed.");
        await loadCellar();
        const held = new Set(S.slotsOf(await api.cellar.rack.get($("rack").value)).map(s => s.wineId).filter(Boolean));
        for (const w of cellar.wines) w.held = held.has(w.id);
        links = await api.storage.get(LINKS, {});
        lines = [];
        let missed = 0, blocked = false;
        const matches = S.match(entries, cellar.wines);
        for (const [i, entry] of entries.entries()) {
            const known = wineOf(links[entry.key]), { found, suggested } = matches[i], id = known?.id || matches[i].id;
            const options = [...new Set([id, ...found.slice(0, 5).map(c => c.id)].filter(Boolean))].map(id => { const w = wineOf(id); return { id, text: `In PLOC: ${label(w)}${Math.abs((w.volume || 0.75) - entry.volume) < 0.01 ? "" : ` (${(w.volume || 0.75) * 100} cl in PLOC)`}${(w.vintage || null) === entry.vintage ? "" : " (other vintage: a typo in PLOC?)"}` }; });
            let choice = id ? 0 : -1;
            if (!id) {
                say(`Looking for new wines on chaisdoeuvre.fr: ${i + 1} of ${entries.length}…`);
                let ranked = [];
                if (blocked) missed++; else try { ranked = await findSheets(entry); } catch { missed++; blocked = missed >= 3; }
                const good = S.goodSheet(ranked);
                for (const { sheet } of ranked.slice(0, 6)) options.push({ text: `New wine, from: ${sheet.title} · ${sheet.producer} · ${sheet.vintage || "?"}`, sheet });
                options.push({ text: "New wine, with the iCave details only", sheet: null });
                choice = suggested ? 0 : good ? options.findIndex(o => o.sheet === good) : options.length - 1;
            } else options.push({ text: "New wine, with the iCave details only", sheet: null });
            // A new wine is certain when nothing in PLOC looks like it and its sheet is not a guess.
            lines.push({ entry, options, choice, sure: !!id || (!found.length && (options.length === 1 || S.goodSheet(options.filter(o => o.sheet).map(o => ({ sheet: o.sheet, score: S.similarity(`${entry.appellation} ${entry.cuvee} ${entry.producer}`, `${o.sheet.appellation} ${o.sheet.title} ${o.sheet.producer}`) }))) !== null)) });
        }
        renderReview(missed);
    }

    function renderLine(line) {
        const li = el("li"), e = line.entry, select = el("select"), link = el("a", "See the page on chaisdoeuvre.fr", "muted");
        li.append(el("strong", [e.name, e.producer].filter(Boolean).join(" · ")), el("div", [e.vintage || "No vintage", e.volume * 100 + " cl", plural(e.qty, "bottle")].join(" · "), "muted"));
        line.options.forEach((o, i) => select.add(new Option(o.text, i)));
        select.value = line.choice;
        select.setAttribute("aria-label", "Wine in PLOC for " + e.name);
        const update = () => { line.choice = +select.value; const url = line.options[line.choice].sheet?.url; link.hidden = !url; if (url) link.href = url; };
        select.addEventListener("change", update); update();
        li.append(select, link);
        return li;
    }
    function renderReview(missed) {
        const unsure = lines.filter(l => !l.sure), sure = lines.filter(l => l.sure);
        $("unsure").replaceChildren(...unsure.map(renderLine)); $("sure").replaceChildren(...sure.map(renderLine));
        $("sureBox").hidden = !sure.length; $("sureTitle").textContent = `${plural(sure.length, "wine")} recognised`;
        $("reviewText").textContent = (unsure.length ? `Choose the right line for ${plural(unsure.length, "wine")}. Your choices are remembered.` : "Every wine was recognised.") + (missed ? ` chaisdoeuvre.fr did not answer for ${plural(missed, "wine")}: go back later to get their details, or continue with the iCave details only.` : "");
        say(`iCave: ${plural(lines.reduce((n, l) => n + l.entry.qty, 0), "bottle")}, ${plural(lines.length, "wine")}.`);
        show("review");
    }

    // ---------- Purchases ----------
    /** Reads the deposits commented "Chais d'œuvre". The rack can be synced without them, so an error is only said. */
    async function readMoves(send) {
        try {
            const cache = await api.storage.get(DEPOSITS, {});
            try { moves = await B.readDeposits(send, cache, say); } finally { await api.storage.set(DEPOSITS, cache); }
            movesNote = moves.unread ? `${plural(moves.unread, "iCave deposit")} could not be opened: purchases may be missing.` : "";
        } catch (e) { moves = null; movesNote = `Purchases are not checked: ${e.message}.`; }
    }
    /** Per wine of the plan: what the shop delivered, what to note, and the shop price when there is no estimate. */
    async function purchases(plan, creations) {
        const groups = new Map(), items = []; let asked = 0, silent = 0;
        for (const { entry, options, choice } of moves ? lines : []) {
            const ref = options[choice].id || "new:" + entry.key, g = groups.get(ref) || { ref, entry, tags: [], inside: 0 };
            g.tags.push(entry.tag); g.inside += entry.qty; groups.set(ref, g);
        }
        for (const g of groups.values()) {
            const delivered = B.deliveries(g.tags, moves.deposits); if (!delivered.length) continue;
            const known = wineOf(g.ref), bottles = Math.max(known?.bottles || 0, plan.newStock[g.ref] || 0), todo = B.missing({ bottles, inside: g.inside }, cellar.orders.filter(o => o.wineId === g.ref), cellar.shops, delivered);
            let price = null;
            if (!(known ? known.estimate : creations[g.ref].estimatePrice) && silent < 3) {
                say(`Looking for prices on chaisdoeuvre.fr: ${++asked}…`);
                try { price = await findPrice(g.entry); } catch { silent++; }
            }
            if (todo.give.length + todo.add.length + todo.left || price) items.push({ ref: g.ref, inside: g.inside, delivered, price, todo });
        }
        return { items, silent };
    }
    async function findPrice(e) {
        const seen = new Map();
        for (const text of [`${e.producer} ${e.cuvee || e.appellation}`, `${e.appellation} ${e.cuvee} ${e.producer}`]) {
            for (const p of demo ? demo.products : await search(`${text} ${e.vintage || ""}`.trim())) seen.set(p.handle, p);
            const price = B.shopPrice(e, [...seen.values()]); if (price) return price;
        }
        return null;
    }

    // ---------- Grapes ----------
    /** Wines that get their grapes: the new ones, those of the rack that have none, and those an earlier sync filled without the percentages. Also what each unknown name becomes. */
    async function grapesToFill() {
        const { style, book } = cellar.grapes, wines = [], names = new Map(), seen = new Set(), saved = await api.storage.get(GRAPES, {}); let silent = 0;
        if (style) for (const { entry, options, choice } of lines) {
            const o = options[choice], ref = o.id || "new:" + entry.key, known = o.id && wineOf(o.id); if (seen.has(ref)) continue;
            seen.add(ref);
            let from = known ? G.fromComments(known.comments) : o.sheet && { text: o.sheet.grapes, exact: o.sheet.vintage === entry.vintage };
            if (known?.grapes && !(from?.exact && G.parse(from.text).some(p => p.percent))) continue;
            if (known && !from && silent < 3) {
                say(`Looking for grapes on chaisdoeuvre.fr: ${wines.length + 1}…`);
                try { const sheet = S.goodSheet(await findSheets(entry)); from = sheet && { text: sheet.grapes, exact: sheet.vintage === entry.vintage }; } catch { silent++; }
            }
            const parts = G.parse(from?.text); if (!parts.length) continue;
            const w = { ref, parts, exact: from.exact, seen: known?.grapes || "" };
            // Grapes already there are only completed when they are the same ones, without percentages.
            if (w.seen) { const list = G.known(parts, Object.fromEntries(parts.map(p => { const past = saved[p.key]; return [p.key, past ?? G.resolve(p.key, book).id]; })), book, true); if (G.compose(list, book, style, false) !== w.seen || (G.compose(list, book, style) === w.seen && !G.lacking(list, book, style).length)) continue; }
            wines.push(w);
            for (const p of parts) {
                if (!names.has(p.key)) {
                    const r = G.resolve(p.key, book), past = saved[p.key], kept = past === "" || book.plain.some(g => g.id === past);
                    names.set(p.key, { ...p, ...r, count: 0, asked: r.how !== "same" && !kept, choice: r.how !== "same" && kept ? past : r.id || "" });
                }
                names.get(p.key).count++;
            }
        }
        return { wines, names, silent };
    }
    const grapesOf = (w, g) => G.known(w.parts, Object.fromEntries([...g.names].map(([k, n]) => [k, n.choice])), cellar.grapes.book, w.exact);
    const NEW = "+";
    function renderGrapes(g, changed) {
        const others = [...g.names.values()].filter(n => n.how !== "same"), plain = cellar.grapes.book.plain, nameOf = id => plain.find(p => p.id === id)?.name;
        const line = n => {
            const li = el("li"), select = el("select"), group = document.createElement("optgroup"), first = [...new Set([n.id, ...n.near].filter(Boolean))];
            li.append(el("strong", n.name), el("div", [plural(n.count, "wine"), n.how === "synonym" ? "another name of the same grape" : n.how === "close" ? "looks like a spelling of this grape" : "not in PLOC"].join(" · "), "muted"));
            for (const id of first) select.add(new Option(`Use: ${nameOf(id)}`, id));
            select.add(new Option("Leave out", "")); select.add(new Option(`Add "${n.name}" to PLOC as a new grape`, NEW));
            group.label = "Use another grape of PLOC"; for (const p of [...plain].filter(p => !first.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name))) group.append(new Option(p.name, p.id));
            select.append(group); select.value = n.choice; select.setAttribute("aria-label", "Grape in PLOC for " + n.name);
            select.addEventListener("change", () => { n.choice = select.value; changed(); });
            li.append(select); return li;
        };
        const ask = others.filter(n => n.asked), past = others.filter(n => !n.asked);
        $("grapes").replaceChildren(...ask.map(line)); $("oldGrapes").replaceChildren(...past.map(line));
        $("grapeBox").hidden = !others.length; $("grapeText").hidden = !ask.length; $("oldGrapeBox").hidden = !past.length; $("oldGrapeTitle").textContent = `${plural(past.length, "grape")} matched before`;
        return ask.length;
    }

    async function preview() {
        const rack = await api.cellar.rack.get($("rack").value);
        if (!rack) throw new Error("This rack is no longer in PLOC.");
        const creations = {}, stock = Object.fromEntries(cellar.wines.map(w => [w.id, w.bottles])), elsewhere = {}, missing = new Set();
        for (const other of (await api.cellar.rack.getAll()).toArray()) if (other.id !== rack.id) for (const s of S.slotsOf(other)) if (s.wineId) elsewhere[s.wineId] = (elsewhere[s.wineId] || 0) + 1;
        const wanted = lines.map(({ entry, options, choice }) => {
            const o = options[choice], ref = o.id || "new:" + entry.key;
            if (!o.id) { creations[ref] = S.wineData(entry, o.sheet, cellar.lists); creations[ref].missing.forEach(m => missing.add(m)); }
            return { ref, qty: entry.qty };
        });
        const plan = S.plan(wanted, { rows: rack.rows, columns: rack.columns, slots: S.slotsOf(rack) }, stock, elsewhere);
        const { items: buys, silent } = await purchases(plan, creations), steps = b => [...b.todo.give, ...b.todo.add], noted = buys.reduce((n, b) => n + steps(b).length, 0), priced = buys.filter(b => b.price).length, elsewhereBought = buys.filter(b => b.todo.left);
        const g = await grapesToFill(), filled = () => g.wines.filter(w => w.parts.some(p => g.names.get(p.key).choice)).length;
        ready = { g, rackId: rack.id, rackName: rack.name, seen: S.layout(rack), plan, creations, buys, noted, priced };
        const held = S.slotsOf(rack).filter(s => s.wineId).length, news = Object.keys(creations).length, moreStock = Object.entries(plan.newStock).filter(([ref]) => !creations[ref]);
        const numbers = [["Bottles in the rack", `${held} → ${plan.total}`], ["Bottles added", plan.place.length], ["Bottles removed from the rack", plan.clear.length], ["New wines", news], ["Rows", plan.addedRows ? `${rack.rows} → ${plan.rows}` : `${rack.rows} (large enough)`], ["Wines whose stock goes up", moreStock.length]];
        if (moves) numbers.push(["Chais d'œuvre purchases to note", noted], ["Estimates from chaisdoeuvre.fr", priced + Object.values(creations).filter(c => c.estimatePrice).length]);
        if (cellar.grapes.style) numbers.push(["Wines getting their grapes", filled()]);
        $("numbers").replaceChildren(...numbers.flatMap(([k, v]) => [el("dt", k), el("dd", String(v))]));
        const count = list => { const m = new Map(); for (const x of list) m.set(x, (m.get(x) || 0) + 1); return [...m]; }, nameOf = ref => label(creations[ref] || wineOf(ref) || { name: "Unknown wine" });
        $("details").replaceChildren(...[
            ...count(plan.clear.map(s => s.wineId)).map(([id, n]) => `− ${n} · ${nameOf(id)}`), ...count(plan.place.map(s => s.ref)).map(([ref, n]) => `+ ${n} · ${nameOf(ref)}${creations[ref] ? " (new)" : ""}`),
            ...moreStock.map(([id, n]) => `Stock ${stock[id] || 0} → ${n} · ${nameOf(id)}`),
            ...buys.flatMap(b => steps(b).map(s => `Purchase of ${s.qty} at Chais d'œuvre, ${s.day.split("-").reverse().join("/")} · ${nameOf(b.ref)}`)), ...buys.filter(b => b.price).map(b => `Estimate ${b.price} € · ${nameOf(b.ref)}`),
            ...elsewhereBought.map(b => `To check by hand: ${b.todo.left} from Chais d'œuvre for iCave, bought elsewhere for PLOC · ${nameOf(b.ref)}`)].map(t => el("li", t)));
        const listGrapes = () => $("grapeDetails").replaceChildren(...g.wines.map(w => ({ w, l: grapesOf(w, g) })).filter(x => x.l.length).map(({ w, l }) => el("li", `Grapes: ${l.map(x => (x.percent && cellar.grapes.style.share || x.percent && cellar.grapes.book.shares.length ? x.percent + "% " : "") + x.grape.name).join(", ")} · ${nameOf(w.ref)}`)));
        const askedGrapes = renderGrapes(g, () => { $("numbers").lastElementChild.textContent = filled(); listGrapes(); }); listGrapes();
        const alerts = [];
        if (held && plan.clear.length > held / 2) alerts.push(`More than half of this rack would be emptied. Check that "${rack.name}" is really your iCave rack.`);
        if (missing.size) alerts.push(`Some new wines will have no ${[...missing].join(", ")}, because PLOC has no exact match.`);
        if (elsewhereBought.length) alerts.push(`${plural(elsewhereBought.length, "wine")} came from Chais d'œuvre according to iCave, but from elsewhere according to PLOC: left as they are, see the details.`);
        const halted = Object.keys(await api.storage.get(PENDING, {})).length;
        if (halted) alerts.push(`The last run stopped while noting a purchase: the stock of ${plural(halted, "wine")} will be checked.`);
        if (!cellar.grapes.style) alerts.push("Grapes are not filled in: this app does not recognise how your wines store them." + (cellar.grapes.sample ? ` Example: ${cellar.grapes.sample.slice(0, 150)}` : ""));
        else if (g.wines.some(w => w.exact && w.parts.length > 1 && w.parts.some(p => p.percent)) && !cellar.grapes.style.share && !cellar.grapes.book.shares.length) alerts.push(`Grapes are filled in without percentages: no wine of your cellar shows how PLOC stores them. Example: ${cellar.grapes.sample.slice(0, 150)}`);
        const newShares = new Set(g.wines.flatMap(w => cellar.grapes.style ? G.lacking(grapesOf(w, g), cellar.grapes.book, cellar.grapes.style) : []));
        if (newShares.size) alerts.push(`Your cellar stores each percentage as a grape of its own, like "${cellar.grapes.book.shares[0].name}". ${plural(newShares.size, "missing one")} will be added.`);
        if (g.silent) alerts.push("chaisdoeuvre.fr did not answer for some grapes.");
        if (silent) alerts.push("chaisdoeuvre.fr did not answer for some prices.");
        if (movesNote) alerts.push(movesNote);
        $("alert").textContent = alerts.join(" "); $("alert").hidden = !alerts.length;
        const nothing = !(plan.clear.length + plan.place.length + plan.addedRows + news + moreStock.length + noted + priced + halted + filled() + askedGrapes);
        say(nothing ? `The rack already matches iCave${moves ? ", and its purchases are noted" : ""}.` : `Nothing is written yet. Rack: ${rack.name}.`);
        $("apply").hidden = nothing;
        if (nothing) await remember();
        show("preview");
    }

    /** Remembers which PLOC wine each iCave reference is. */
    async function remember() {
        for (const l of lines) { const id = l.options[l.choice].id; if (id) links[l.entry.key] = id; }
        await api.storage.set(LINKS, links);
        await api.storage.set(RACK, $("rack").value);
    }

    async function applyPlan() {
        const { plan, creations, rackName, buys, noted, priced } = ready, ids = {};
        if (!await api.dialog.confirm({ title: "Apply to PLOC?", message: `Rack "${rackName}": ${plan.place.length} added, ${plan.clear.length} removed, ${plural(Object.keys(creations).length, "wine")} created, ${plural(plan.addedRows, "row")} added.${noted + priced ? ` ${plural(noted, "purchase")} and ${plural(priced, "estimate")} noted.` : ""}${[...ready.g.names.values()].some(n => n.choice === NEW) ? ` New in PLOC's list of grapes: ${[...ready.g.names.values()].filter(n => n.choice === NEW).map(n => n.name).join(", ")}.` : ""} A backup is made first.` })) return;
        say("Making a backup…");
        let backup = null;
        try { backup = await api.backup.createBackupFile(); } catch { /* asked just below */ }
        if (!backup && !await api.dialog.confirm({ title: "No backup", message: "PLOC could not make a backup. Continue without one?" })) return say("Nothing was changed.");
        await remember();
        const K = demo ? demo.K : { Wine, Owner, Order, Vendor, Grape }, { g } = ready, isNew = [...g.names.values()].filter(n => n.choice === NEW);
        for (const n of isNew) { say(`Adding the grape ${n.name}…`); n.choice = await G.create(api, K, n.name); }
        if (isNew.length) cellar.grapes.book.plain.push(...isNew.map(n => ({ id: n.choice, name: n.name, key: n.key, uses: 0 })));
        const saved = await api.storage.get(GRAPES, {}); for (const n of g.names.values()) if (n.how !== "same") saved[n.key] = n.choice; await api.storage.set(GRAPES, saved);
        const { book, style } = cellar.grapes, lists = g.wines.map(w => grapesOf(w, g)), lacking = [...new Set(lists.flatMap(l => G.lacking(l, book, style)))];
        for (const [i, name] of lacking.entries()) { say(`Adding percentages to PLOC's grapes: ${i + 1} of ${lacking.length}…`); book.shares.push({ id: await G.create(api, K, name), name, percent: name.match(/^[\d.]+/)[0], key: S.norm(name.replace(/^[\d.]+% /, "")) }); }
        const fills = g.wines.map((w, i) => ({ ref: w.ref, seen: w.seen, value: G.compose(lists[i], book, style) })).filter(f => f.value && f.value !== f.seen);
        for (const f of fills) if (creations[f.ref]) creations[f.ref].grapes = f.value;
        try {
            await S.apply(api, K, { ...ready, progress: say, onCreated: async (ref, id) => { ids[ref] = id; links[ref.slice(4)] = id; await api.storage.set(LINKS, links); } });
        } catch (e) { $("apply").hidden = true; await loadCellar(); throw new Error(e.message + " To start again, reopen this mini app."); }
        let result;
        const old = fills.filter(f => !creations[f.ref]).map(f => ({ id: f.ref, value: f.value, seen: f.seen })), inNew = fills.length - old.length; let grapesDone = inNew;
        try { result = await B.apply(api, K, buys.map(b => ({ ...b, id: ids[b.ref] || b.ref })), say, await api.storage.get(PENDING, {}), p => api.storage.set(PENDING, p)); grapesDone += await G.apply(api, old, say); }
        catch (e) { $("apply").hidden = true; throw new Error(`The rack is right, but not every purchase, estimate or grape was noted: ${e.message} Reopen this mini app to go on: nothing is written twice.`); }
        $("doneText").textContent = `"${rackName}" now holds your ${plural(plan.total, "iCave bottle")}.${noted + priced ? ` ${plural(result.purchases, "purchase")} and ${plural(result.estimates, "estimate")} noted.` : ""}${grapesDone ? ` ${plural(grapesDone, "wine")} got ${grapesDone === 1 ? "its" : "their"} grapes.` : ""}`;
        say("The rack was checked after writing.");
        show("done");
    }

    // ---------- Start ----------
    const reveal = on => { $("reveal").checked = on; $("password").type = on ? "text" : "password"; };
    $("reveal").addEventListener("change", () => reveal($("reveal").checked));
    $("login").addEventListener("submit", ev => {
        ev.preventDefault();
        const password = $("password").value;
        $("password").value = ""; reveal(false);
        run(async () => { say("Signing in to iCave…"); if (demo) await readMoves(demo.send); await review(demo ? S.readBook([{ total: demo.rows.length, rows: demo.rows }]) : await S.readAccount(o => api.network.request(o), $("email").value.trim(), password, say, readMoves)); });
    });
    $("usePasted").addEventListener("click", () => run(async () => {
        const file = $("file").files[0];
        if (!file) throw new Error("Choose the saved file first.");
        const page = S.readAnswer(await file.text());
        if (!page) throw new Error("This file does not contain the iCave cellar book.");
        moves = null; movesNote = "Purchases are not checked: this needs a sign-in.";
        await review(S.readBook([page]));
    }));
    $("toPreview").addEventListener("click", () => run(preview));
    $("back").addEventListener("click", () => show("review"));
    $("apply").addEventListener("click", () => run(applyPlan));
    $("open").addEventListener("click", () => run(() => api.ui.openRack(ready.rackId)));
    $("address").href = $("address").textContent = `${S.DATA}&limit=1000&offset=0`;

    (async () => {
        await loadCellar();
        if (!cellar.racks.length) return say("Create a rack for iCave in PLOC first, then come back.");
        const saved = await api.storage.get(RACK, null), guess = cellar.racks.find(r => r.id === saved) || cellar.racks.find(r => S.norm(r.name).replace(/ /g, "").includes("icave"));
        $("rack").add(new Option("Choose a rack", ""));
        for (const r of cellar.racks) $("rack").add(new Option(r.name, r.id));
        $("rack").value = guess?.id || "";
        for (const b of ["#login button", "#usePasted"]) document.querySelector(b).addEventListener("click", ev => { if (!$("rack").value) { ev.preventDefault(); ev.stopImmediatePropagation(); say("Choose a rack first.", true); scrollTo(0, 0); } }, true);
        show("start");
        if (demo) { $("email").value = "demo@example.com"; $("password").value = "demo"; }
        say(demo ? "Demo with invented wines: open this page from PLOC to use your cellar." : "iCave is only read. Your PLOC rack changes after a preview.");
    })().catch(e => e.code === "PERMISSION_DENIED" ? api.ui.closeWindow() : say("Something went wrong: " + e.message, true));
})();
