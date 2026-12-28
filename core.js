// Sync logic, without any screen: reading iCave, matching, plan, writes. Exposed as globalThis.IcaveSync.
(() => {
    const norm = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        .replace(/œ/g, "oe").replace(/\b(premier|1er)\b/g, "1er").replace(/\bst\b/g, "saint").replace(/[^a-z0-9]+/g, " ").trim();
    const FILLER = new Set("domaine domaines chateau maison famille clos de du des d la le les l et and pere fils sa sarl scea earl aoc aop vin cuvee magnum monopole azienda agricola az agr tenuta vineyard vineyards vignoble vignobles wines estate lieu dit dits".split(" "));
    const words = s => new Set(norm(s).split(" ").filter(w => w && !FILLER.has(w) && !/^(19|20)\d\d$/.test(w)).map(w => w.length > 3 ? w.replace(/s$/, "") : w));

    /** Similarity of two names, 0 to 1 (Dice coefficient on the significant words). 1 = same words. */
    function similarity(a, b) {
        const x = words(a), y = words(b);
        if (!x.size || !y.size) return 0;
        return 2 * [...x].filter(w => y.has(w)).length / (x.size + y.size);
    }

    /** Bottle volume in liters. No format given means a standard bottle; an unknown one gives null. */
    function volume(text) {
        const t = norm(String(text ?? "").replace(/(\d)[.,](\d)/g, "$1p$2"));
        if (!t) return 0.75;
        const m = t.match(/(\d+(?:p\d+)?) ?(cl|ml|l)\b/);
        if (m) return +(parseFloat(m[1].replace("p", ".")) / { cl: 100, ml: 1000, l: 1 }[m[2]]).toFixed(4);
        for (const [name, liters] of [["double magnum", 3], ["magnum", 1.5], ["demi", 0.375], ["jeroboam", 3], ["mathusalem", 6], ["imperiale", 6], ["bouteille", 0.75]])
            if (t.includes(name)) return liters;
        return null;
    }

    const decode = s => String(s ?? "").replace(/<[^>]+>/g, " ").replace(/&#0?39;|&rsquo;/g, "'").replace(/&([a-z])(acute|grave|circ|uml|cedil);/gi, (_, l, a) => (l + { acute: "\u0301", grave: "\u0300", circ: "\u0302", uml: "\u0308", cedil: "\u0327" }[a.toLowerCase()]).normalize("NFC")).replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    const colorIn = text => ["rouge", "blanc", "rosé"].find(c => norm(text).split(" ").includes(norm(c))) || "";

    // ---------- iCave ----------
    /** The same wine in the cellar book and in the movements: iCave writes both names alike. */
    const tagOf = (name, vintage, liters) => [norm(name), vintage || "", liters].join("|");
    /** One row of the iCave cellar book. Throws when something is not understood: a guess could move bottles. */
    function readRow(row) {
        const text = f => { const t = decode(row[f]); return t === "-" ? "" : t; };
        const appellation = text("appellation"), cuvee = text("denomination"), year = text("millesime"), qty = Number(decode(row.total_bouteille ?? row.quantity_available));   // total: also the bottles waiting for a withdrawal
        const name = [appellation, cuvee].filter(Boolean).join(" ") || text("producteur");
        const bad = why => new Error(`iCave: ${why} for "${name || row.reference}".`);
        if (!row.reference) throw bad("no reference");
        if (!name) throw bad("no name");
        if (!Number.isInteger(qty) || qty < 0) throw bad("unreadable quantity");
        const liters = volume(text("contenance_label") || text("contenance_html"));
        const robe = text("robe") || decode(String(row.robe_html ?? "").match(/data-content="([^"]*)"/)?.[1]);
        if (liters === null) throw bad("unknown bottle format");
        return {
            key: String(row.reference), tag: tagOf([appellation, cuvee, text("producteur")].join(" "), /^(19|20)\d\d$/.test(year) ? +year : null, liters), qty, name, appellation, cuvee, producer: text("producteur"), vintage: /^(19|20)\d\d$/.test(year) ? +year : null,
            volume: liters, robe, color: colorIn(robe), country: text("provenance_pays")
        };
    }

    /**
     * The text of iCave's answer, or a page saved by a browser. Browsers take this answer for a web page and break its
     * decorative fields, so when it is no longer JSON only the plain fields are read, row by row.
     */
    function readAnswer(text) {
        // Signed out, iCave answers an error with an empty list: it must not pass for an empty cellar.
        try { const p = JSON.parse(text); return Array.isArray(p?.rows) && !p.error ? p : null; } catch { /* read below */ }
        const total = String(text).match(/"total":"?(\d+)/), value = (part, key) => {
            const m = part.match(new RegExp('"' + key + '":("(?:[^"\\\\]|\\\\.)*"|null|\\d+)'));
            try { return m ? JSON.parse(m[1]) : undefined; } catch { return undefined; }
        };
        const parts = String(text).split(/(?=\{"reference":")/).slice(1), keys = ["reference", "robe", "appellation", "denomination", "producteur", "contenance_label", "millesime", "provenance_pays", "total_bouteille", "quantity_available"];
        if (!total || !parts.length) return null;
        const rows = parts.map(part => Object.fromEntries(keys.map(k => [k, value(part, k)])));
        // A missing format would silently mean 75 cl, so every field must be there.
        if (rows.some(row => keys.some(k => row[k] === undefined))) throw new Error("iCave: this file is damaged, some wines cannot be read.");
        return { total: +total[1], rows };
    }

    /** Pages of the cellar book -> wines. Refuses an incomplete list, which would remove bottles from the rack. */
    function readBook(pages) {
        const rows = new Map();
        for (const page of pages) for (const row of page.rows) { const e = readRow(row); rows.set(e.key, e); }
        const total = Number(pages[0]?.total);
        if (!Number.isInteger(total)) throw new Error("iCave: the number of wines is missing.");
        if (rows.size !== total) throw new Error(`iCave: ${rows.size} wines read out of ${total}. Nothing was changed.`);
        return [...rows.values()].filter(e => e.qty > 0);
    }

    const DATA = "https://icave.eu/module/wwwicave/ajax?action=getCellarBookBootstrapTable&ajax=1&order=asc";
    /** Signs in and reads the whole cellar book. `request` is sdk.network.request. The password is sent once, to icave.eu only. `more(send)` can read other pages while signed in. */
    async function readAccount(request, email, password, progress = () => {}, more = null) {
        const cookies = {};
        const ask = async options => {
            const res = await request(options);
            if (!res) throw new Error("icave.eu did not answer. Check your connection.");
            for (const [name, value] of Object.entries(res.headers || {})) if (name.toLowerCase() === "set-cookie")
                for (const [, k, v] of String(value).matchAll(/(PHPSESSID|PrestaShop-\w+)=([^;,\s]+)/g)) cookies[k] = v;
            return res;
        };
        // "ajax" makes iCave answer without a redirect, which could lose the session.
        const login = await ask({
            url: "https://icave.eu/connexion", method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ email, passwd: password, back: "my-account", SubmitLogin: "1", ajax: "true" }).toString()
        });
        let answer = null;
        try { answer = JSON.parse(login.body); } catch { /* judged by the next request */ }
        if (answer?.hasError) throw new Error("iCave refused the sign-in: " + decode((answer.errors || []).join(" ")) + ".");

        const read = (offset, headers) => ask({ url: `${DATA}&limit=100&offset=${offset}`, method: "GET", headers });
        // PLOC may keep the session by itself or not (undocumented): otherwise the cookies are sent by hand.
        const names = Object.keys(cookies), byHand = { Cookie: names.map(k => k + "=" + cookies[k]).join("; ") };
        let headers = {}, res = await read(0, headers), first = readAnswer(res.body || "");
        if (!first && names.length) { headers = byHand; res = await read(0, headers); first = readAnswer(res.body || ""); }
        if (!first) throw new Error(`PLOC could not stay signed in to iCave (sign-in ${login.status}, ${answer ? "accepted" : "unclear"}; cookies ${names.length}; list ${res.status}). Use "Signing in does not work?" below.`);
        const pages = [first];
        for (let offset = 100; offset < Number(first.total); offset += 100) {
            progress(`Reading iCave: ${offset} of ${first.total} wines…`);
            const page = readAnswer((await read(offset, headers)).body || "");
            if (!page) throw new Error("iCave stopped answering. Nothing was changed.");
            pages.push(page);
        }
        const book = readBook(pages);
        if (more) await more(o => ask({ ...o, headers: { ...o.headers, ...headers } }));
        return book;
    }

    // ---------- Matching with PLOC ----------
    const full = e => `${e.appellation} ${e.cuvee} ${e.producer.replace(/\(.*?\)/g, "")}`;
    /**
     * PLOC wines that could be this one, best first, always of the same vintage. `held` marks the wines already in the
     * iCave rack: they come first, and may have another bottle size (often left at 75 cl in PLOC), but then a human confirms.
     */
    function candidates(entry, wines) {
        const text = full(entry), short = text.slice(entry.appellation.length);
        return wines.filter(w => (w.vintage || null) === entry.vintage).map(w => {
            const name = `${w.name} ${w.cuvee || ""}`, place = w.appellation || "", owner = w.owner || "";
            const variants = [`${place} ${name} ${owner}`, `${place} ${name}`], score = Math.max(...variants.map(v => similarity(text, v)));
            const sameSize = Math.abs((w.volume || 0.75) - entry.volume) < 0.01;
            // One name says the same as the other, with extra words on one side only.
            const x = words(text), within = variants.some(v => { const y = words(v); return [...x].every(t => y.has(t)) || [...y].every(t => x.has(t)); });
            return { id: w.id, held: !!w.held, sameSize, within, score: sameSize ? Math.max(score, 0.95 * similarity(short, `${name} ${owner}`)) : 0.8 * Math.max(score, similarity(short, `${name} ${owner}`)) };
        }).filter(c => (c.sameSize || c.held) && c.score >= (c.held ? 0.4 : 0.5)).sort((a, b) => (b.score + b.held * 0.1) - (a.score + a.held * 0.1));
    }
    /** The wine to use without asking: the same words, or nearly for a wine already in the iCave rack, and no rival. */
    function certain(list) {
        const same = list.filter(c => c.sameSize && c.score === 1), heldSame = same.filter(c => c.held);
        if (same.length) return same.length === 1 ? same[0].id : heldSame.length === 1 ? heldSame[0].id : null;
        const [first, second] = list;
        return first?.held && first.sameSize && first.within && first.score >= 0.75 && !(second?.score > first.score - 0.15) ? first.id : null;
    }
    /**
     * Matches a whole list. A PLOC wine certain for one iCave wine is not proposed for the others, and one claimed by two
     * is certain for neither. Wines of the rack left without a match are then proposed with another vintage: often a typo.
     */
    function match(entries, wines) {
        const rank = c => c.score + (c.held ? 0.1 : 0) - (c.otherVintage ? 0.3 : 0);
        const all = entries.map(entry => ({ found: candidates(entry, wines), id: null })), taken = new Set();
        const scoreOf = (m, id) => m.found.find(c => c.id === id)?.score || 0;
        for (let again = true; again;) {
            const news = all.map(m => m.id ? null : certain(m.found)).map((id, i) => id && !all.some((o, j) => j !== i && !o.id && scoreOf(o, id) >= scoreOf(all[i], id)) ? id : null);
            again = news.some(Boolean);
            news.forEach((id, i) => { if (id) { all[i].id = id; taken.add(id); } });
            for (const m of all) if (!m.id) m.found = m.found.filter(c => !taken.has(c.id));
        }
        const free = wines.filter(w => w.held && !taken.has(w.id));
        all.forEach((m, i) => {
            if (m.id) return;
            const others = candidates(entries[i], free.filter(w => w.vintage && w.vintage !== entries[i].vintage).map(w => ({ ...w, vintage: entries[i].vintage })));
            m.found.push(...others.filter(c => c.sameSize && (c.score >= 0.8 || (c.within && c.score >= 0.6))).map(c => ({ ...c, otherVintage: true })));
            m.found.sort((a, b) => rank(b) - rank(a));
        });
        // Suggestion shown first to the user, only for the iCave wine closest to it.
        for (const m of all) {
            const c = m.found[0], rival = c && all.some(o => o !== m && o.found.some(x => x.id === c.id && rank(x) > rank(c)));
            m.suggested = m.id || (c && !rival && (c.held ? c.score >= 0.5 : c.within && c.score >= 0.75) ? c.id : null);
        }
        return all;
    }

    // ---------- chaisdoeuvre.fr ----------
    /** One product of the shop's search. The vintage comes from the sheet, never from the address: addresses are reused. */
    function parseSheet(product) {
        const fields = {};
        for (const [, li] of String(product.body || product.body_html || "").matchAll(/<li>([\s\S]*?)<\/li>/g)) {
            const text = decode(li), at = text.indexOf(":");
            if (at > 0) fields[norm(text.slice(0, at))] ??= text.slice(at + 1).trim();
        }
        if (!fields.appellation) return null;                                  // boxes, subscriptions, gift cards...
        const num = s => { const m = String(s ?? "").replace(",", ".").match(/\d+(\.\d+)?/); return m ? +m[0] : null; };
        const range = s => { const m = String(s ?? "").match(/(\d+)\D+(\d+)/); return m ? { from: +m[1], to: +m[2] } : null; };
        const drink = fields["a boire"] || "", peak = drink.match(/apog[ée]e\D*(\d{4})/i), window = drink.match(/de (\d{4}) [àa] (\d{4})/);
        return {
            title: decode(product.title).replace(/\s+-\s+(19|20)\d\d\s+-\s+.*$/, "").trim(),
            producer: fields.producteur || product.vendor || "", vintage: num(fields.millesime?.match(/\b(19|20)\d\d\b/)?.[0]),
            appellation: fields.appellation, places: (fields.region || "").split(",").map(s => s.trim()).filter(Boolean), color: colorIn(fields.type),
            grapes: fields.cepages || fields.cepage || "", degree: num(fields["degre d alcool"]), volume: volume(fields.format),
            drinkPeriod: window ? { from: +window[1], to: +window[2] } : null, apogee: peak ? { from: +peak[1], to: +peak[1] } : null,
            service: range(fields["temperature de service"]), price: num(product.price) >= 5 ? num(product.price) : null,   // less is a placeholder
           
            url: "https://www.chaisdoeuvre.fr/products/" + product.handle
        };
    }

    /** Sheets that could describe this wine. The search always answers something, so the score decides. */
    function rankSheets(entry, products) {
        return products.map(parseSheet).filter(s => s && (!s.color || !entry.color || s.color === entry.color))
            .map(sheet => ({ sheet, exact: sheet.vintage === entry.vintage, score: similarity(full(entry), `${sheet.appellation} ${sheet.title} ${sheet.producer}`) }))
            .filter(c => c.score >= 0.6).sort((a, b) => b.score - a.score || b.exact - a.exact);
    }
    /** The sheet proposed by default, or null. */
    const goodSheet = ranked => ranked[0]?.score >= 0.88 ? ranked[0].sheet : null;

    /** Fields of the new wine, from the sheet, or from iCave alone. What depends on the vintage needs a sheet of the same vintage. */
    function wineData(entry, sheet, lists) {
        const by = (list, name) => name ? list.filter(x => norm(x.name) === norm(name)) : [];
        // Named like "Domaine X Meursault Les Y", without repeating the producer.
        const title = sheet ? sheet.title : entry.name, maker = sheet?.producer || entry.producer, inTitle = words(title);
        const data = { name: maker && ![...words(maker)].every(w => inTitle.has(w)) ? `${maker} ${title}` : title, bottles: 0, missing: [] };
        if (entry.vintage) data.vintage = entry.vintage;
        const format = lists.formats.find(f => Math.abs((f.volume || 0) - entry.volume) < 0.01);
        if (format) data.bottleFormatId = format.id; else data.missing.push("bottle format");
        data.producer = sheet?.producer || entry.producer;
        const owner = by(lists.owners, data.producer)[0] || by(lists.owners, entry.producer)[0];
        if (owner) data.ownerId = owner.id;
        // PLOC has its own colours for sweet and sparkling wines.
        const kind = [[/liquoreux|moelleux/, "liquoreux"], [/effervescent/, "effervescent"]].find(([r]) => r.test(norm(entry.robe)))?.[1];
        const color = [kind, entry.color, sheet?.color].filter(Boolean).map(s => by(lists.colors, s)[0] || lists.colors.find(c => norm(c.name).split(" ").includes(norm(s)))).find(Boolean);
        if (color) data.colorId = color.id; else data.missing.push("colour");

        const places = sheet?.places || [], country = [...places, entry.country].map(p => by(lists.countries, p)[0]).find(Boolean);
        const inCountry = regionId => { const r = lists.regions.find(r => r.id === regionId); return !country || !r?.countryId || r.countryId === country.id; };
        const regions = places.flatMap(p => by(lists.regions, p)).filter(r => inCountry(r.id));
        const names = [sheet?.appellation, entry.appellation].filter(Boolean).flatMap(n => [n, n.replace(/\s+(1er|premier|grand)\s+cru.*$/i, "")]);
        const found = names.map(n => by(lists.appellations, n).filter(a => inCountry(a.regionId))).find(l => l.length) || [];
        const place = found.find(a => regions.some(r => r.id === a.regionId)) || (found.length === 1 ? found[0] : null);
        const region = place ? lists.regions.find(r => r.id === place.regionId) : regions[0];
        if (place) data.appellationId = place.id; else data.missing.push("appellation");
        if (region) data.regionId = region.id; else data.missing.push("region");
        const countryId = region?.countryId || country?.id;
        if (countryId) data.countryId = countryId;
        if (!sheet) return data;

        const same = sheet.vintage === entry.vintage;
        if (sheet.service) data.service = sheet.service;
        if (same) {
            for (const f of ["degree", "drinkPeriod", "apogee"]) if (sheet[f]) data[f] = sheet[f];
            if (sheet.price && sheet.volume === entry.volume) data.estimatePrice = sheet.price;
        }
        data.comments = [sheet.appellation, sheet.grapes && (same ? "Grapes: " : `Grapes (${sheet.vintage || "other"} vintage): `) + sheet.grapes, `Source: ${sheet.url}`].filter(Boolean).join("\n");
        return data;
    }

    // ---------- Plan ----------
    /**
     * What to change so that the rack holds exactly `wanted` = [{ ref, qty }].
     * rack = { rows, columns, slots: [{ row, column, wineId }] }, stock and elsewhere = { wineId: bottles }.
     * Bottles already in place do not move. Rows are added at the end when the rack is too small.
     */
    function plan(wanted, rack, stock, elsewhere) {
        if (!wanted.length) throw new Error("The iCave list is empty. Nothing is changed, because this would empty the rack.");
        if (!(rack.columns > 0) || !(rack.rows >= 0)) throw new Error("This rack has no grid (rows and columns), so it cannot be filled.");
        const goal = new Map();
        for (const { ref, qty } of wanted) goal.set(ref, (goal.get(ref) || 0) + qty);
        const at = (r, c) => r + ":" + c, kept = new Map(), clear = [], used = new Set();
        for (const s of [...rack.slots].sort((a, b) => a.row - b.row || a.column - b.column)) if (s.wineId) {
            const n = kept.get(s.wineId) || 0;
            if (n < (goal.get(s.wineId) || 0)) { kept.set(s.wineId, n + 1); used.add(at(s.row, s.column)); } else clear.push(s);
        }
        const todo = [], free = [];
        for (const [ref, n] of goal) for (let i = kept.get(ref) || 0; i < n; i++) todo.push(ref);
        for (let r = 0; r < rack.rows; r++) for (let c = 0; c < rack.columns; c++) if (!used.has(at(r, c))) free.push({ row: r, column: c });
        const addedRows = Math.max(0, Math.ceil((todo.length - free.length) / rack.columns));
        for (let r = rack.rows; r < rack.rows + addedRows; r++) for (let c = 0; c < rack.columns; c++) free.push({ row: r, column: c });
        // The stock only goes up, and only when PLOC knows fewer bottles than its racks would hold.
        const newStock = {};
        for (const [ref, n] of goal) { const need = n + (elsewhere[ref] || 0); if (need > (stock[ref] || 0)) newStock[ref] = need; }
        return { clear, place: todo.map((ref, i) => ({ ...free[i], ref })), addedRows, rows: rack.rows + addedRows, columns: rack.columns, newStock, total: [...goal.values()].reduce((a, b) => a + b, 0) };
    }

    const slotsOf = rack => [...(rack.rackItems ?? [])].filter(i => !i.deleted).map(i => ({ row: i.row, column: i.column, wineId: i.wine?.id || null }));
    const layout = rack => JSON.stringify([rack.rows, rack.columns, slotsOf(rack).filter(s => s.wineId).sort((a, b) => a.row - b.row || a.column - b.column).map(s => [s.row, s.column, s.wineId])]);

    /** Creates one wine and returns its id. An error can come after the write, so the cellar is checked before failing. */
    async function createWine(sdk, K, data) {
        const { missing, producer, ...fields } = data;
        const before = new Set((await sdk.cellar.wine.getAll()).toArray().map(w => w.id));
        if (producer && !fields.ownerId) {
            let owner = (await sdk.cellar.owner.getAll()).toArray().find(o => norm(o.name) === norm(producer));
            if (!owner) { owner = new K.Owner({ name: producer }); await owner.save(); }
            if (owner.id) fields.ownerId = owner.id;
        }
        const wine = new K.Wine({ name: fields.name });
        Object.assign(wine, fields);
        let failure = null;
        try { await wine.save(); } catch (e) { failure = e; }
        const id = wine.id || (await sdk.cellar.wine.getAll()).toArray().find(w => !before.has(w.id) && w.name === fields.name && (w.vintage || null) === (fields.vintage || null))?.id;
        if (!id) throw failure || new Error(`PLOC did not create "${fields.name}".`);
        return id;
    }

    /**
     * Writes a plan. `seen` is the layout shown in the preview: if the rack changed since, nothing is written.
     * creations = { ref: wine data }. onCreated(ref, id) is called at once, so that a new run never creates a wine twice.
     */
    async function apply(sdk, K, { rackId, seen, plan: p, creations, onCreated, progress = () => {} }) {
        const check = await sdk.cellar.rack.get(rackId);
        if (!check || layout(check) !== seen) throw new Error("The rack changed since the preview. Nothing was written: start again.");
        const ids = {}, list = Object.entries(creations);
        for (const [i, [ref, data]] of list.entries()) {
            progress(`Creating wine ${i + 1} of ${list.length}…`);
            ids[ref] = await createWine(sdk, K, data);
            await onCreated(ref, ids[ref]);
        }
        const idOf = ref => ids[ref] || ref;

        // Read again: creating wines takes time, and saving an old copy would undo changes made meanwhile.
        progress("Filling the rack…");
        const rack = await sdk.cellar.rack.get(rackId);
        if (!rack || layout(rack) !== seen) throw new Error("The rack changed during the sync. New wines were created, but the rack was not touched: start again.");
        const wines = new Map(), target = new Map(slotsOf(rack).filter(s => s.wineId).map(s => [s.row + ":" + s.column, s.wineId]));
        const load = async id => { if (!wines.has(id)) wines.set(id, await sdk.cellar.wine.get(id)); const w = wines.get(id); if (!w) throw new Error("A wine is no longer in PLOC. The rack was not touched."); return w; };
        // Stock to find at the end, for every wine touched: removing a bottle from the rack must not change it.
        const expected = {};
        for (const id of new Set([...p.clear.map(s => s.wineId), ...p.place.map(s => idOf(s.ref)), ...Object.keys(p.newStock).map(idOf)])) expected[id] = (await load(id)).bottles || 0;
        for (const [ref, n] of Object.entries(p.newStock)) expected[idOf(ref)] = Math.max(expected[idOf(ref)], n);

        let failure = null;
        if (p.clear.length || p.place.length || p.addedRows) {
            rack.rows = p.rows;
            for (const s of p.clear) { rack.getRackItem(s.row, s.column).wine = null; target.delete(s.row + ":" + s.column); }
            for (const s of p.place) { rack.addRackItemAt(s.row, s.column, await load(idOf(s.ref))); target.set(s.row + ":" + s.column, idOf(s.ref)); }
            if (p.addedRows) rack.populateRackItems();
            // An error can come after the write: the check below decides.
            try { await rack.save(); } catch (e) { failure = e; }
        }

        progress("Checking…");
        const after = await sdk.cellar.rack.get(rackId), got = slotsOf(after).filter(s => s.wineId);
        if (after.rows !== p.rows || got.length !== target.size || got.some(s => target.get(s.row + ":" + s.column) !== s.wineId))
            throw new Error("PLOC did not save the rack as planned" + (failure ? ` (${failure.message})` : "") + ". Check it, and restore the backup if needed.");
        for (const [id, n] of Object.entries(expected)) {
            const wine = await sdk.cellar.wine.get(id);
            if ((wine.bottles || 0) === n) continue;
            wine.bottles = n;
            await wine.save();
            if ((await sdk.cellar.wine.get(id)).bottles !== n) throw new Error(`The rack is right, but PLOC did not save the stock of "${wine.name}" (${n} expected).`);
        }
    }

    globalThis.IcaveSync = { norm, similarity, volume, decode, tagOf, readRow, readAnswer, readBook, readAccount, DATA, candidates, certain, match, parseSheet, rankSheets, goodSheet, wineData, plan, slotsOf, layout, apply };
})();
