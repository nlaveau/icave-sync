# iCave sync

A mini app for [PLOC](https://www.ploc.co), the wine cellar app. It makes one PLOC rack match the bottles you store at
[icave.eu](https://icave.eu). Unofficial: not affiliated with PLOC, iCave or Chais d'Œuvre.

- iCave is only read. Your PLOC rack changes after a preview, a confirmation and a backup.
- Wines missing from PLOC are created with details from [chaisdoeuvre.fr](https://www.chaisdoeuvre.fr), which receives their names as searches.
- Bottles that left iCave are removed from the rack, not consumed. Rows are added when the rack is too small.
- Bottles that iCave received with the comment "Chais d'œuvre" get a purchase from that supplier, dated from the deposit, and an estimate from the shop when there is none. The stock does not change, and purchases from other suppliers are left alone.
- Grapes come from the shop's page, for new wines and for wines of the rack that have none. They are matched to grapes PLOC already has (Grenache Noir becomes Grenache), with the percentages of that vintage; you check the names that differ, and a grape is only added when you ask for it.
- Your iCave password is sent only to icave.eu and is never saved.

Install: in PLOC, open *Mini apps*, add one, and paste `https://nlaveau.github.io/icave-sync/`.
Opened in a normal browser, the page shows a demo with invented wines.
