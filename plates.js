// Les seules plaques proposées dans l'appli : PL = poids lourds, VL = véhicules légers.
const PLATES = {
  PL: [
    "AD-588-DN",
    "DJ-889-DC",
    "DR-825-QM",
    "EE-289-JJ",
    "GQ-211-LP",
  ],
  VL: [
    "CH-697-TC",
    "FD-787-PR",
    "GR-487-MF",
    "GR-529-MF",
    "GR-552-MF",
    "GR-572-MF",
    "HH-088-ME",
    "HH-360-MD",
  ],
};
const PLATE_GROUPS = { PL: ["Poids lourds (PL)", "🔵"], VL: ["Véhicules légers (VL)", "🟠"] };

function renderPlates() {
  for (const id of ["vehicle", "late-vehicle"]) {
    const groups = Object.entries(PLATE_GROUPS)
      .filter(([kind]) => PLATES[kind].length)
      .map(([kind, [label, dot]]) => {
        const group = document.createElement("optgroup");
        group.label = label;
        for (const plate of PLATES[kind]) {
          const option = new Option(`${dot} ${plate}`, plate);
          option.className = `plate-${kind.toLowerCase()}`;
          group.append(option);
        }
        return group;
      });
    document.getElementById(id).replaceChildren(new Option("Choisir…", ""), ...groups);
  }
}
