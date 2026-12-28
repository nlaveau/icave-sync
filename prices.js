// Price logic, without any screen: which wines need an estimate, and which product of chaisdoeuvre.fr each one is.
(() => {
    const SHOP = "https://www.chaisdoeuvre.fr";
    const norm = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        .replace(/œ/g, "oe").replace(/\b(premier|1er)\b/g, "1er").replace(/\bst\b/g, "saint").replace(/[^a-z0-9]+/g, " ").trim();
    const FILLER = new Set("domaine domaines chateau maison famille clos de du des d la le les l et and pere fils sa sarl scea earl aoc aop vin cuvee magnum monopole azienda agricola az agr tenuta vineyard vineyards vignoble vignobles wines estate lieu dit dits cru champagne cave bodega bodegas".split(" "));
    const words = s => new Set(norm(s).split(" ").filter(w => w && !FILLER.has(w) && !/^(19|20)\d\d$/.test(w)).map(w => w.length > 3 ? w.replace(/s$/, "") : w));
    const common = (x, y) => { let n = 0; for (const w of x) if (y.has(w)) n++; return n; };
    /** Dice similarity of two sets of words, 0 to 1. */
    const alike = (x, y) => x.size && y.size ? 2 * common(x, y) / (x.size + y.size) : 0;

    const decode = s => { let t = String(s ?? "").replace(/<[^>]+>/g, " "); for (const [a, b] of [[/&#0?39;|&rsquo;/g, "'"], [/&nbsp;/g, " "], [/&quot;/g, '"'], [/&amp;/g, "&"]]) t = t.replace(a, b); return t.replace(/\s+/g, " ").trim(); };
    /** Bottle volume in liters, null when unknown. */
    function volume(text) {
        const m = String(text ?? "").replace(",", ".").match(/(\d+(?:\.\d+)?)\s*(cl|ml|l)\b/i);
        if (m) return +(m[1] / { cl: 100, ml: 1000, l: 1 }[m[2].toLowerCase()]).toFixed(4);
        const t = norm(text);
        return [["double magnum", 3], ["jeroboam", 3], ["imperiale", 6], ["mathusalem", 6], ["magnum", 1.5], ["demi", 0.375], ["bouteille", 0.75]].find(([n]) => t.includes(n))?.[1] ?? null;
    }

    /** One product of the shop -> a wine with its price, or null for anything else. The vintage comes from the sheet: titles and addresses are reused. */
    function readProduct(p) {
        const f = {};
        for (const [, li] of String(p.body_html || "").matchAll(/<li>([\s\S]*?)<\/li>/g)) { const t = decode(li), at = t.indexOf(":"); if (at > 0) f[norm(t.slice(0, at))] ??= t.slice(at + 1).trim(); }
        // Prices under 5 are placeholders.
        const offer = p.variants?.[0], price = Number(offer?.price);
        if (!f.appellation || !(price >= 5) || p.variants.length !== 1) return null;
        const title = decode(p.title).replace(/\s+-\s+(19|20)\d\d\s+-\s+.*$/, "").trim(), producer = f.producteur || p.vendor || "", year = f.millesime?.match(/\b(19|20)\d\d\b/)?.[0];
        // A reduced price is not the value of the wine.
        return { title, producer, appellation: f.appellation, vintage: year ? +year : null, volume: /^(magnum|double magnum|jéroboam|impériale|mathusalem|demi)/i.test(title) ? volume(title.split(" ").slice(0, 2).join(" ")) : volume(f.format), color: norm(f.type).split(" ").find(c => ["rouge", "blanc", "rose"].includes(c)) || "",
            price: Math.max(price, Number(offer.compare_at_price) || 0), url: SHOP + "/products/" + p.handle, date: p.published_at || "",
            all: words(`${f.appellation} ${title} ${producer}`), own: words(`${title} ${producer}`), maker: words(producer) };
    }

    /**
     * Products that could be this wine, best first: always the same vintage and bottle size.
     * wine = { name, cuvee, owner, appellation, color, vintage, volume }.
     */
    function candidates(wine, products) {
        const name = `${wine.name} ${wine.cuvee || ""}`, texts = [words(`${wine.appellation} ${name} ${wine.owner}`), words(`${name} ${wine.owner}`)], every = texts[0], color = norm(wine.color).split(" ").find(c => ["rouge", "blanc", "rose"].includes(c));
        const found = [];
        for (const p of products) {
            if (p.vintage !== (wine.vintage || null) || Math.abs((p.volume || 0.75) - (wine.volume || 0.75)) > 0.01) continue;
            if (color && p.color && p.color !== color) continue;
            if (p.maker.size && !common(p.maker, every)) continue;             // another producer
            const score = Math.max(...texts.flatMap(t => [alike(t, p.all), alike(t, p.own)]));
            if (score >= 0.6) found.push({ ...p, score, stranger: common(p.maker, every) < p.maker.size });
        }
        return found.sort((a, b) => b.score - a.score || (b.date > a.date ? 1 : -1));
    }
    /** True when the first product can be used without asking: a close name, and no other product as close at another price.
     *  A producer with one more word can be somebody else (Haut-Brion, Les Carmes Haut-Brion), so its name must be closer. */
    const sure = list => !!list.length && list[0].score >= (list[0].stranger ? 0.9 : 0.85) && !list.slice(1).some(c => c.score > list[0].score - 0.15 && Math.abs(c.price - list[0].price) > 0.5);

    /** Wines bought at one of these suppliers with a purchase that has no price. */
    function wanted(wines, orders, vendorIds) {
        const ids = new Set(orders.filter(o => o.purchases > 0 && !(o.unitPrice > 0) && vendorIds.has(o.vendorId)).map(o => o.wineId));
        return wines.filter(w => ids.has(w.id));
    }
    const isShop = name => /chais.{0,3}d.{0,3}oe?uvre/.test(norm(name));

    /**
     * Reads the whole catalogue, page by page and slowly, because the shop refuses fast readers. `state` = { page, products }
     * is updated on the way, so that a new try goes on from the page that failed. Only the vintages in `years` are kept.
     */
    async function catalogue(request, state, years, progress = () => {}, wait = ms => new Promise(r => setTimeout(r, ms))) {
        for (; !state.complete; state.page++) {
            if (state.page > 300) throw new Error("The catalogue of chaisdoeuvre.fr is longer than expected.");
            let items = null;
            for (const pause of [state.page > 1 ? 1500 : 0, 15000, 30000, 60000]) {
                if (pause > 1500) progress(state.page, true);
                await wait(pause);
                let res = null;
                try { res = await request(`${SHOP}/products.json?limit=250&page=${state.page}`); } catch (e) { if (e.code === "PERMISSION_DENIED") throw e; }
                if (res?.status === 200) { try { items = JSON.parse(res.body).products; } catch { /* cut answer: try again */ } if (Array.isArray(items)) break; items = null; }
                else if (res && res.status !== 429 && res.status < 500) throw new Error(`chaisdoeuvre.fr answered ${res.status}.`);
            }
            if (!items) throw new Error(`chaisdoeuvre.fr stopped answering at page ${state.page}. Press the button again in a few minutes: it goes on from there.`);
            for (const p of items) { const r = readProduct(p); if (r && years.has(r.vintage)) state.products.push(r); }
            state.complete = items.length < 250;
            progress(state.page, false);
        }
        return state.products;
    }

    /**
     * Writes the estimates. changes = [{ id, price, seen }], seen = the estimate shown to the user: a wine changed since is left alone.
     * Returns { done, skipped } and throws at the first value PLOC did not keep.
     */
    async function apply(sdk, changes, progress = () => {}) {
        let done = 0; const skipped = [];
        for (const [i, { id, price, seen }] of changes.entries()) {
            progress(i + 1);
            const wine = await sdk.cellar.wine.get(id);                 // fresh copy: saving an old one would undo other changes
            if (!wine || (wine.estimatePrice || 0) !== (seen || 0)) { skipped.push(id); continue; }
            wine.estimatePrice = price;
            await wine.save();
            if ((await sdk.cellar.wine.get(id))?.estimatePrice !== price) throw new Error(`PLOC did not save the estimate of "${wine.name}". ${done} estimates were saved before it.`);
            done++;
        }
        return { done, skipped };
    }

    globalThis.ChaisPrices = { norm, words, alike, volume, readProduct, candidates, sure, wanted, isShop, catalogue, apply };
})();
