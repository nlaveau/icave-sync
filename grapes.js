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

    /** How this cellar writes the grapes of a wine: with ids or names, and which separator. null when it is not understood. */
    function styleOf(wines, grapes) {
        const ids = new Set(grapes.map(g => g.id)), names = new Set(grapes.map(g => norm(g.name))), seps = {}; let byId = 0, byName = 0, all = 0;
        for (const w of wines) if (w.grapes) {
            for (const [s] of w.grapes.matchAll(/\s*[,;|]\s*/g)) seps[s] = (seps[s] || 0) + 1;
            for (const t of w.grapes.split(/[,;|]/).map(t => t.trim()).filter(Boolean)) { all++; if (ids.has(t)) byId++; else if (names.has(norm(t)) || names.has(norm(t.replace(/^[\d.,]+\s*%\s*/, "")))) byName++; }
        }
        if (!all || Math.max(byId, byName) < all * 0.6) return null;
        return { ids: byId >= byName, sep: Object.entries(seps).sort((a, b) => b[1] - a[1])[0]?.[0] || "," };
    }

    /** The grapes of PLOC, the most used first. Those like "10% Grenache" are kept apart: they are never proposed. */
    function bookOf(wines, grapes) {
        const uses = {}; for (const w of wines) for (const t of String(w.grapes || "").split(/[,;|]/)) { const k = t.trim(); uses[k] = (uses[k] || 0) + 1; }
        const all = grapes.filter(g => g.id && g.name).map(g => ({ id: g.id, name: g.name, key: norm(g.name), uses: (uses[g.id] || 0) + (uses[g.name] || 0) })).sort((a, b) => b.uses - a.uses);
        return { plain: all.filter(g => !/\d\s*%/.test(g.name)), shares: all.filter(g => /^\s*[\d.,]+\s*%/.test(g.name)).map(g => ({ ...g, percent: round(g.name.match(/[\d.,]+/)[0]), key: norm(g.name.replace(/^\s*[\d.,]+\s*%/, "")) })) };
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

    /**
     * The value of the wine's grape field, or "" when no grape is known. ids = { key: PLOC grape id or null }.
     * Percentages are only used when PLOC already has each of these shares as a grape: otherwise they would make new ones.
     */
    function compose(parts, ids, book, style, exact) {
        const known = parts.map(p => ({ ...p, grape: book.plain.find(g => g.id === ids[p.key]) })).filter(p => p.grape);
        const shares = exact && known.length === parts.length ? known.map(p => p.percent && book.shares.find(s => s.percent === p.percent && s.key === p.grape.key)) : [];
        const use = shares.length && shares.every(Boolean) ? shares : known.map(p => p.grape);
        return [...new Set(use.map(g => style.ids ? g.id : g.name))].join(style.sep);
    }

    /** The line written in the comments when the wine was created: { text, exact }, exact = of the same vintage. */
    function fromComments(comments) { const m = String(comments || "").match(/^Grapes( \([^)]*\))?: (.+)$/m); return m ? { text: m[2], exact: !m[1] } : null; }

    /** Fills the grapes of wines that have none. fills = [{ id, value }]. */
    async function apply(sdk, fills, progress = () => {}) {
        let done = 0;
        for (const [i, { id, value }] of fills.entries()) {
            progress(`Noting grapes: ${i + 1} of ${fills.length}…`);
            const wine = await sdk.cellar.wine.get(id); if (!wine || wine.grapes || !value) continue;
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

    globalThis.IcaveGrapes = { parse, styleOf, bookOf, resolve, compose, fromComments, apply, create };
})();
