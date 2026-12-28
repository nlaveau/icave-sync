// Outside PLOC there is no sdk: a small invented cellar, kept in memory, to try the screens.
(() => {
    if (typeof sdk !== "undefined" && !sdk.isMock) return;
    const list = a => ({ toArray: () => a }), copy = o => Object.assign(Object.create(Object.getPrototypeOf(o)), o);
    const tables = { wine: [], owner: [], rack: [] };
    let next = 1;
    const model = table => class {
        constructor(data) { Object.assign(this, data); }
        async save() { this.id ||= table + next++; const all = tables[table], at = all.findIndex(x => x.id === this.id); if (at < 0) all.push(copy(this)); else all[at] = copy(this); }
    };
    const Wine = model("wine"), Owner = model("owner");
    class Rack extends model("rack") {
        getRackItem(r, c) { return this.rackItems.find(i => i.row === r && i.column === c) || null; }
        addRackItemAt(row, column, wine = null) { let i = this.getRackItem(row, column); if (!i) this.rackItems.push(i = { row, column, wine: null }); if (wine) i.wine = wine; return i; }
        populateRackItems() { for (let r = 0; r < this.rows; r++) for (let c = 0; c < this.columns; c++) this.addRackItemAt(r, c); }
    }
    const repo = table => ({ getAll: async () => list(tables[table].map(copy)), get: async id => { const x = tables[table].find(x => x.id === id); return x ? Object.assign(copy(x), x.rackItems && { rackItems: x.rackItems.map(i => ({ ...i })) }) : null; } });
    const fixed = (...names) => ({ getAll: async () => list(names.map((n, i) => ({ id: n[0] + i, name: n, countryId: "F0", regionId: "B0", volume: [.75, 1.5][i] }))) });
    tables.owner.push(new Owner({ id: "o1", name: "Domaine des Exemples" }));
    tables.wine.push(new Wine({ id: "w1", name: "Meursault Les Essais", vintage: 2020, bottles: 3, ownerId: "o1" }), new Wine({ id: "w2", name: "Chinon Vieilles Vignes", vintage: 2018, bottles: 2, ownerId: "o1" }), new Wine({ id: "w3", name: "Bandol La Démo Réserve", vintage: 2019, bottles: 1, ownerId: "o1" }));
    tables.rack.push(new Rack({ id: "r1", name: "iCave (demo)", rows: 1, columns: 4, rackItems: [{ row: 0, column: 0, wine: { id: "w2" } }, { row: 0, column: 1, wine: { id: "w1" } }] }));
    const row = (reference, millesime, appellation, denomination, robe, quantity_available, contenance_html = "75 cl") => ({ reference, millesime, appellation, denomination, producteur: "Domaine Des EXEMPLES", provenance_pays: "France", robe_html: `<p data-content="${robe}"></p>`, contenance_html, quantity_available });
    const rows = [row("d1", 2020, "Meursault", "Les Essais", "Blanc", 3), row("d2", 2019, "Bandol", "La Démo", "Rouge", 1), row("d3", 2022, "Morgon", "Fictif", "Rouge", 2), row("d4", 2021, "Chablis", "Imaginaire", "Blanc", 1, "150 cl")];
    const store = {};
    globalThis.IcaveDemo = {
        rows, K: { Wine, Owner },
        sdk: {
            cellar: { wine: repo("wine"), owner: repo("owner"), rack: repo("rack"), color: fixed("Rouge", "Blanc", "Rosé"), bottleFormat: fixed("Bouteille", "Magnum"), country: fixed("France"), region: fixed("Bourgogne"), appellation: fixed("Morgon", "Chablis") },
            storage: { get: async (k, d) => store[k] ?? d, set: async (k, v) => { store[k] = v; } },
            dialog: { confirm: async p => confirm(p.message) }, backup: { createBackupFile: async () => ({}) }, ui: { openRack: async () => alert("Opens the rack in PLOC."), closeWindow: async () => {} }
        }
    };
})();
