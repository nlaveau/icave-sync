(() => {
    const S = globalThis.IcaveSync, demo = globalThis.IcaveDemo, api = demo ? demo.sdk : sdk;
    const $ = id => document.getElementById(id), LINKS = "icave-sync.links", RACK = "icave-sync.rack";
    const DATA = "https://icave.eu/module/wwwicave/ajax?action=getCellarBookBootstrapTable&ajax=1&order=asc";
    const PAGE = 100, wait = ms => new Promise(r => setTimeout(r, ms));
    let cellar, lines = [], links = {}, ready = null;      // lines = [{ entry, options, choice, sure }]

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

    // ---------- iCave ----------
    let cookies = {};
    async function icave(url, options = {}) {
        const headers = { ...options.headers };
        if (options.useCookies) headers.Cookie = Object.entries(cookies).map(c => c.join("=")).join("; ");
        const res = await api.network.request({ url, method: options.method || "GET", headers, ...(options.body ? { body: options.body } : {}) });
        if (!res) throw new Error("icave.eu did not answer. Check your connection.");
        for (const [name, value] of Object.entries(res.headers || {})) if (name.toLowerCase() === "set-cookie")
            for (const [, k, v] of String(value).matchAll(/(PHPSESSID|PrestaShop-\w+)=([^;,\s]+)/g)) cookies[k] = v;
        return res;
    }
    const asPage = text => S.readAnswer(text || "");

    async function readIcave(email, password) {
        const form = new URLSearchParams({ email, passwd: password, back: "my-account", SubmitLogin: "1" }).toString();
        let first = null, useCookies = false, refused = false;
        cookies = {};
        // PLOC may keep the session by itself or not (undocumented): the second try sends the cookies by hand.
        for (useCookies of [false, true]) {
            await icave("https://icave.eu/connexion", { useCookies });
            const res = await icave("https://icave.eu/connexion", { method: "POST", body: form, headers: { "Content-Type": "application/x-www-form-urlencoded" }, useCookies });
            // A wrong password is not sent twice, so as not to lock the account.
            if (/class="alert alert-danger"/.test(res.body || "")) { refused = true; break; }
            first = asPage((await icave(`${DATA}&limit=${PAGE}&offset=0`, { useCookies })).body);
            if (first || !Object.keys(cookies).length) break;
        }
        if (refused) throw new Error("iCave refused this email or password.");
        if (!first) throw new Error(`PLOC could not stay signed in to iCave (cookies seen: ${Object.keys(cookies).length}). Use "Signing in does not work?" below.`);
        const pages = [first];
        for (let offset = PAGE; offset < Number(first.total); offset += PAGE) {
            say(`Reading iCave: ${offset} of ${first.total} wines…`);
            const page = asPage((await icave(`${DATA}&limit=${PAGE}&offset=${offset}`, { useCookies })).body);
            if (!page) throw new Error("iCave stopped answering. Nothing was changed.");
            pages.push(page);
        }
        return S.readBook(pages);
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
    async function loadCellar() {
        const all = async name => (await api.cellar[name].getAll()).toArray();
        const wines = await all("wine");                    // alone first: this is what asks for the permission
        const [owners, racks, formats, colors, countries, regions, appellations] = await Promise.all(["owner", "rack", "bottleFormat", "color", "country", "region", "appellation"].map(all));
        const name = (list, id) => list.find(x => x.id === id)?.name || "";
        cellar = {
            racks, lists: { owners, formats, colors, countries, regions, appellations },
            wines: wines.map(w => ({ id: w.id, name: w.name || "", cuvee: w.cuvee, vintage: w.vintage || null, bottles: w.bottles || 0, owner: name(owners, w.ownerId), appellation: name(appellations, w.appellationId), volume: formats.find(f => f.id === w.bottleFormatId)?.volume }))
        };
    }
    const wineOf = id => cellar.wines.find(w => w.id === id);
    const label = w => [w.name, w.owner || w.producer, w.vintage].filter(Boolean).join(" · ");

    async function review(entries) {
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
        ready = { rackId: rack.id, rackName: rack.name, seen: S.layout(rack), plan, creations };
        const held = S.slotsOf(rack).filter(s => s.wineId).length, news = Object.keys(creations).length, moreStock = Object.entries(plan.newStock).filter(([ref]) => !creations[ref]);
        const numbers = [["Bottles in the rack", `${held} → ${plan.total}`], ["Bottles added", plan.place.length], ["Bottles removed from the rack", plan.clear.length], ["New wines", news], ["Rows", plan.addedRows ? `${rack.rows} → ${plan.rows}` : `${rack.rows} (large enough)`], ["Wines whose stock goes up", moreStock.length]];
        $("numbers").replaceChildren(...numbers.flatMap(([k, v]) => [el("dt", k), el("dd", String(v))]));
        const count = list => { const m = new Map(); for (const x of list) m.set(x, (m.get(x) || 0) + 1); return [...m]; }, nameOf = ref => label(creations[ref] || wineOf(ref) || { name: "Unknown wine" });
        $("details").replaceChildren(...[
            ...count(plan.clear.map(s => s.wineId)).map(([id, n]) => `− ${n} · ${nameOf(id)}`), ...count(plan.place.map(s => s.ref)).map(([ref, n]) => `+ ${n} · ${nameOf(ref)}${creations[ref] ? " (new)" : ""}`),
            ...moreStock.map(([id, n]) => `Stock ${stock[id] || 0} → ${n} · ${nameOf(id)}`)].map(t => el("li", t)));
        const alerts = [];
        if (held && plan.clear.length > held / 2) alerts.push(`More than half of this rack would be emptied. Check that "${rack.name}" is really your iCave rack.`);
        if (missing.size) alerts.push(`Some new wines will have no ${[...missing].join(", ")}, because PLOC has no exact match.`);
        $("alert").textContent = alerts.join(" "); $("alert").hidden = !alerts.length;
        const nothing = !(plan.clear.length + plan.place.length + plan.addedRows + news + moreStock.length);
        say(nothing ? "The rack already matches iCave." : `Nothing is written yet. Rack: ${rack.name}.`);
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
        const { plan, creations, rackName } = ready;
        if (!await api.dialog.confirm({ title: "Apply to PLOC?", message: `Rack "${rackName}": ${plan.place.length} added, ${plan.clear.length} removed, ${plural(Object.keys(creations).length, "wine")} created, ${plural(plan.addedRows, "row")} added. A backup is made first.` })) return;
        say("Making a backup…");
        let backup = null;
        try { backup = await api.backup.createBackupFile(); } catch { /* asked just below */ }
        if (!backup && !await api.dialog.confirm({ title: "No backup", message: "PLOC could not make a backup. Continue without one?" })) return say("Nothing was changed.");
        await remember();
        const K = demo ? demo.K : { Wine, Owner };
        try {
            await S.apply(api, K, { ...ready, progress: say, onCreated: async (ref, id) => { links[ref.slice(4)] = id; await api.storage.set(LINKS, links); } });
        } catch (e) { $("apply").hidden = true; await loadCellar(); throw new Error(e.message + " To start again, reopen this mini app."); }
        $("doneText").textContent = `"${rackName}" now holds your ${plural(plan.total, "iCave bottle")}.`;
        say("The rack was checked after writing.");
        show("done");
    }

    // ---------- Start ----------
    $("login").addEventListener("submit", ev => {
        ev.preventDefault();
        const password = $("password").value;
        $("password").value = "";
        run(async () => { say("Signing in to iCave…"); await review(demo ? S.readBook([{ total: demo.rows.length, rows: demo.rows }]) : await readIcave($("email").value.trim(), password)); });
    });
    $("usePasted").addEventListener("click", () => run(async () => {
        const file = $("file").files[0];
        if (!file) throw new Error("Choose the saved file first.");
        const page = S.readAnswer(await file.text());
        if (!page) throw new Error("This file does not contain the iCave cellar book.");
        await review(S.readBook([page]));
    }));
    $("toPreview").addEventListener("click", () => run(preview));
    $("back").addEventListener("click", () => show("review"));
    $("apply").addEventListener("click", () => run(applyPlan));
    $("open").addEventListener("click", () => run(() => api.ui.openRack(ready.rackId)));
    $("address").href = $("address").textContent = `${DATA}&limit=1000&offset=0`;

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
