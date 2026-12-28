// Grapes: from the shop's sentence to grapes PLOC already has. Exposed as globalThis.IcaveGrapes.
(() => {
    const { norm } = globalThis.IcaveSync;
    // Names of the same grape. The first one is preferred when PLOC has several.
    const SAME = `grenache, grenache noir, garnacha, garnacha tinta, garnatxa negra, cannonau | grenache blanc, garnacha blanca, garnatxa blanca | gamay, gamay noir, gamay noir a jus blanc | carignan, carignan noir, carinena, mazuelo, samso
        | malbec, cot | syrah, shiraz, serine | mourvedre, monastrell, mataro | vermentino, rolle, vermentinu | pinot meunier, meunier | chenin blanc, chenin, pineau de la loire | sauvignon blanc, sauvignon | savagnin, savagnin blanc, nature
        | poulsard, ploussard | melon de bourgogne, melon | macabeu, maccabeu, macabeo, viura | cinsault, cinsaut | tempranillo, tinta roriz, aragones, aragonez, tinto fino, tinta de toro, cencibel, tinta del pais | pinot gris, pinot grigio, grauburgunder
        | pinot blanc, pinot bianco, weissburgunder | pinot noir, pinot nero, spatburgunder, blauburgunder | sciaccarello, sciaccarellu, sciacarello, sciacarellu | nielluccio, niellucciu | zinfandel, primitivo | braucol, fer servadou, fer | altesse, roussette
        | touriga franca, touriga francesa | picpoul, piquepoul, picpoul blanc | muscat blanc a petits grains, muscat a petits grains, muscat petits grains, moscato bianco | bianco gentile, biancu gentile | mondeuse noire, mondeuse | clairette, clairette blanche
        | nero d avola, calabrese | sylvaner, silvaner | trousseau, bastardo | loin de l oeil, len de l el | semillon, semillon blanc | cabernet sauvignon, cabernet | xarello, xarel lo | blaufrankisch, lemberger | durif, petite sirah, petite syrah | vaccarese, brun argente | grolleau, grolleau noir | jacquere | terret noir, terret`
        .split("|").map(g => g.split(",").map(n => n.trim()));
    const NOT_A_GRAPE = /\b(cepages?|vins?|vieux|vieilles|reserve|field|blend|complantes?|assemblage|autres?|divers|varietes?|dont|selon|parcelles?|vignes?)\b/;
    const round = s => String(+s.replace(",", "."));

    /** "60% Grenache Noir et 40 % syrah" -> [{ name, percent }]. What is not a grape is left out. */
    function parse(text) {
        const clean = String(text || "").replace(/(\d)[.,](?=\d)/g, "$1.").replace(/\(([^)]*)\)/g, (_, x) => /^\s*[\d.]+\s*%\s*$/.test(x) ? ` ${x} ` : " "), found = new Map();
        for (const part of clean.split(/[,;+/&]|\s(?:et|and)\s/i)) {
            const percent = part.match(/([\d.]+)\s*%/)?.[1];
            const name = part.replace(/[\d.]+(\s*-\s*[\d.]+)?\s*%/g, " ").replace(/\s+/g, " ").trim().replace(/^(environ|compl[ée]t[ée]s? par|par|avec|de la|du|de|d['’])\s*(?=\S)(de la |du |de )?/i, "").replace(/[\s.:]+$/, "").trim(), key = norm(name);
            if (!key || /\d/.test(key) || key.split(" ").length > 6 || NOT_A_GRAPE.test(key) || found.has(key)) continue;
            found.set(key, { key, name: name[0].toUpperCase() + name.slice(1), percent: percent ? round(percent) : null });
        }
        return [...found.values()];
    }

    const isShare = name => /^\s*[\d.,]+\s*%/.test(name), top = votes => { const [k] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0] || []; return k ? JSON.parse(k) : null; };
    /**
     * How this cellar writes the grapes of a wine. PLOC does not document it, so it is learned from the wines: each text is reduced to
     * its grapes (G) and numbers (N), and the most common shape is used. Returns null when most wines are not understood, or
     * { ids, plain: { head, between, tail }, share: { head, mid, between, tail, first: "N" | "G", scale } | null, uses }.
     */
    function styleOf(wines, grapes) {
        const texts = wines.map(w => w.grapes).filter(Boolean), byId = new Set(grapes.map(g => g.id)), names = grapes.filter(g => g.name && !isShare(g.name)).map(g => g.name.trim()).sort((a, b) => b.length - a.length);
        const nameRe = names.length ? new RegExp("(?<!\\p{L})(?:" + names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?!\\p{L})", "giu") : null;
        const learn = ids => {
            const plain = {}, share = {}, uses = {}, values = []; let ok = 0;
            for (const text of texts) {
                const seen = t => { uses[t] = (uses[t] || 0) + 1; return "\u0001"; }, nums = [];
                const shape = (ids ? text.replace(/[\w-]+/g, t => byId.has(t) ? seen(t) : t) : nameRe ? text.replace(nameRe, seen) : text).replace(/\d+(?:\.\d+)?/g, n => { nums.push(+n); return "\u0002"; });
                const gaps = shape.split(/[\u0001\u0002]/), order = [...shape].filter(c => c === "\u0001" || c === "\u0002").map(c => c === "\u0001" ? "G" : "N").join("");
                if (!ids && gaps.some(g => /\p{L}/u.test(g))) continue;                    // a name PLOC does not list
                const head = gaps[0], tail = gaps.at(-1), inner = gaps.slice(1, -1), alike = l => l.every(x => x === l[0]);
                if (/^G+$/.test(order) && alike(inner)) { ok++; const k = JSON.stringify([head, inner[0] ?? null, tail]); plain[k] = (plain[k] || 0) + (inner.length ? 3 : 1); }
                else if (/^(NG)+$|^(GN)+$/.test(order)) {
                    const mids = inner.filter((_, i) => i % 2 === 0), betweens = inner.filter((_, i) => i % 2); ok++;
                    if (alike(mids) && alike(betweens)) { const k = JSON.stringify([head, mids[0], betweens[0] ?? null, tail, order[0]]); share[k] = (share[k] || 0) + (betweens.length ? 3 : 1); values.push(...nums); }
                } else if (/^[GN]*G[GN]*$/.test(order)) ok++;                                     // some shares missing
            }
            const p = top(plain), s = top(share), between = p?.[1] ?? (ids ? "," : ", ");
            return { ok, ids, uses, plain: p || s ? { head: p?.[0] || "", between, tail: p?.[2] || "" } : null, share: s && { head: s[0], mid: s[1], between: s[2] ?? between, tail: s[3], first: s[4], scale: values.every(v => v <= 1) ? 0.01 : 1 } };
        };
        const best = [learn(true), learn(false)].sort((a, b) => b.ok - a.ok)[0];
        if (!best.plain || best.ok < texts.length / 2) return null;
        // Written as names, a share is "60% Grenache", as in PLOC's own export.
        if (!best.ids) best.share ??= { ...best.plain, mid: "% ", first: "N", scale: 1 };
        return best;
    }

    /** The grapes of PLOC, the most used first. Those named like "10% Grenache" are kept apart: they are never proposed. */
    function bookOf(style, grapes) {
        const uses = style?.uses || {}, all = grapes.filter(g => g.id && g.name).map(g => ({ id: g.id, name: g.name, key: norm(g.name), uses: (uses[g.id] || 0) + (uses[g.name] || 0) })).sort((a, b) => b.uses - a.uses);
        return { plain: all.filter(g => !isShare(g.name)), shares: all.filter(g => isShare(g.name)).map(g => ({ ...g, percent: round(g.name.match(/[\d.,]+/)[0]), key: norm(g.name.replace(/^\s*[\d.,]+\s*%/, "")) })) };
    }
    /** Letters to change to go from one word to the other. */
    function distance(a, b) {
        let row = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1])); row = next; }
        return row[b.length];
    }
    /**
     * The PLOC grape for a name: { id, how, near }. how = "same" (same name), "synonym", "close" (a spelling), or "" when nothing fits.
     * `near` = other grapes worth proposing.
     */
    function resolve(key, book) {
        const same = book.plain.find(g => g.key === key); if (same) return { id: same.id, how: "same", near: [] };
        const group = SAME.find(g => g.includes(key)), twin = group && group.map(n => book.plain.find(g => g.key === n)).find(Boolean);
        const first = key.split(" ")[0], near = book.plain.filter(g => first.length > 3 && g.key.split(" ")[0] === first).slice(0, 5).map(g => g.id);
        if (twin) return { id: twin.id, how: "synonym", near };
        // A colour makes another grape: Pinot Gris is not a misspelt Pinot Gros.
        const colour = k => k.split(" ").filter(w => /^(noir|noire|blanc|blanche|gris|grise|rose|rouge|nero|bianco)$/.test(w)).join(), close = book.plain.map(g => ({ g, d: distance(key, g.key) })).filter(c => key.length >= 6 && c.d <= (key.length >= 9 ? 2 : 1) && colour(c.g.key) === colour(key)).sort((a, b) => a.d - b.d)[0];
        return close ? { id: close.g.id, how: "close", near } : { id: null, how: "", near };
    }

    /** The grapes of one wine that PLOC knows, with their share: [{ grape, percent }]. ids = { key: PLOC grape id or "" }. */
    function known(parts, ids, book, exact) {
        const list = [];
        for (const p of parts) {
            const grape = book.plain.find(g => g.id === ids[p.key]); if (!grape) continue;
            const old = list.find(x => x.grape === grape), percent = exact && p.percent ? +p.percent : null;
            if (old) old.percent = old.percent && percent ? +(old.percent + percent).toFixed(2) : null; else list.push({ grape, percent });
        }
        for (const x of list) if (!(x.percent > 0 && x.percent < 100)) x.percent = null;      // "100% Syrah" is simply Syrah
        return list;
    }
    /** Some cellars have each share as a grape of its own ("60% Grenache"). This tells which ones are missing: [name]. */
    const usesShareGrapes = (style, book) => style.ids && !style.share && book.shares.length > 0;
    const shareName = x => `${x.percent}% ${x.grape.name}`, shareOf = (x, book) => book.shares.find(s => s.percent === String(x.percent) && s.key === x.grape.key);
    const lacking = (list, book, style) => usesShareGrapes(style, book) ? list.filter(x => x.percent && !shareOf(x, book)).map(shareName) : [];
    /** The value of the wine's grape field, written like in the other wines, with the shares when the shop gives them. "" when no grape is known. */
    function compose(list, book, style, shares = true) {
        if (!list.length) return "";
        const tag = g => style.ids ? g.id : g.name, p = style.plain, s = style.share;
        if (shares && s && list.some(x => x.percent)) {
            const item = x => x.percent ? (s.first === "N" ? +(x.percent * s.scale).toFixed(4) + s.mid + tag(x.grape) : tag(x.grape) + s.mid + +(x.percent * s.scale).toFixed(4)) : tag(x.grape);
            if (list.every(x => x.percent) || ["head", "between", "tail"].every(k => s[k] === p[k])) return s.head + list.map(item).join(s.between) + s.tail;
        }
        return p.head + list.map(x => tag(shares && usesShareGrapes(style, book) && x.percent && shareOf(x, book) || x.grape)).join(p.between) + p.tail;
    }

    /** The line written in the comments when the wine was created: { text, exact }, exact = of the same vintage. */
    function fromComments(comments) { const m = String(comments || "").match(/^Grapes( \([^)]*\))?: (.+)$/m); return m ? { text: m[2], exact: !m[1] } : null; }

    /** Fills the grapes. fills = [{ id, value, seen }], seen = the value shown before: a wine changed since is left alone. */
    async function apply(sdk, fills, progress = () => {}) {
        let done = 0;
        for (const [i, { id, value, seen }] of fills.entries()) {
            progress(`Noting grapes: ${i + 1} of ${fills.length}…`);
            const wine = await sdk.cellar.wine.get(id); if (!wine || (wine.grapes || "") !== (seen || "") || !value) continue;
            wine.grapes = value; await wine.save();
            if ((await sdk.cellar.wine.get(id))?.grapes !== value) throw new Error(`PLOC did not save the grapes of "${wine.name}".`);
            done++;
        }
        return done;
    }
    /** Adds one grape to PLOC, only when the user asked for it. Returns its id. */
    async function create(sdk, K, name) {
        const find = async () => (await sdk.cellar.grape.getAll()).toArray().find(g => norm(g.name) === norm(name))?.id;
        const old = await find(); if (old) return old;
        let failure = null; try { await new K.Grape({ name }).save(); } catch (e) { failure = e; }
        const id = await find(); if (!id) throw new Error(`PLOC did not add the grape "${name}"${failure ? ` (${failure.message})` : ""}. Choose another one, or leave it out.`);
        return id;
    }

    globalThis.IcaveGrapes = { parse, styleOf, bookOf, resolve, known, lacking, compose, fromComments, apply, create };
})();
