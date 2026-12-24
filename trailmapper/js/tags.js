// The pros and cons a run can have. Everyone picks from the same words, so
// "Crowded" is always "Crowded". Add a line here to get a new one, and its
// opposite to the other list, in about the same place.

const FLAG = "M6 21V4M6 4h12l-3 4.5 3 4.5H6";
const STOP = "M4 12h16M12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z";
const VIEW = "M2.5 19 9 8l4 6.5 2.5-3.5 6 8z";
const CAR = "M4 16.5V12l2-5h12l2 5v4.5zM4 12h16M7 16.5V19M17 16.5V19";
const SPEAKER = "M11 5 6.5 9H3v6h3.5L11 19z";
const NO = "M4 4l16 16"; // drawn over the picture for "No ..." tags
const LIGHTS = "M8.5 3h7v18h-7zM12 7.5h.01M12 12h.01M12 16.5h.01";

export const BY_CAR = "Good by car";

export const PROS = {
  "Waterfront": "M3 8c2.2 0 2.2 1.6 4.5 1.6S9.8 8 12 8s2.2 1.6 4.5 1.6S18.8 8 21 8M3 14.5c2.2 0 2.2 1.6 4.5 1.6s2.3-1.6 4.5-1.6 2.2 1.6 4.5 1.6 2.3-1.6 4.5-1.6",
  "In nature": "M12 3 7 9.5h2L5 16h14l-4-6.5h2zM12 16v5",
  "Parks": "M5 19C5 10 10 5 19 5c0 9-5 14-12 12M5 19l8-8",
  "All trail": "M9 21c0-5 7-4.5 7-9S9 8 9 3",
  "Mostly trail": "M9 21c0-5 7-4.5 7-9S9 8 9 3",
  "No highways": CAR + NO,
  "Great views": VIEW,
  "Landmarks": "M4 9l8-5 8 5zM6.5 9v9M10.2 9v9M13.8 9v9M17.5 9v9M3.5 20.5h17",
  "Beach": "M12 11v10M3.5 11a8.5 8.5 0 0 1 17 0zM6 21h12",
  "Destination": FLAG,
  "Shady": "M12 13v8M9.5 17a4.5 4.5 0 0 1-2.7-7.8 5.3 5.3 0 0 1 10.4 0A4.5 4.5 0 0 1 14.5 17z",
  "Quiet": SPEAKER + "M16 9.5l5 5M21 9.5l-5 5",
  "Uncrowded": "M12 11.5a3.8 3.8 0 1 0 0-7.6 3.8 3.8 0 0 0 0 7.6zM5 20.5c0-4.2 3.2-6.3 7-6.3s7 2.1 7 6.3",
  "Few stoplights": LIGHTS,
  "Flat": "M2.5 18.5h19M5 11h14M15.5 7.5 19 11l-3.5 3.5",
  "Easy to follow": "M12 3v18M12 5h6l2.5 2.5L18 10h-6M12 12H6l-2.5 2L6 16h6",
  "Quick run": "M13 3 5 14h6l-1 7 8-11h-6z",
  "Near transit": "M8 4h8a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM5 11h14M8.5 14h.01M15.5 14h.01M8 17l-2 3.5M16 17l2 3.5",
  [BY_CAR]: CAR,
  "Shortcuts": STOP,
  "Easy to extend": "M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4",
  "Works as a loop": "M19 12a7 7 0 1 1-2.2-5.1M17.5 3v4.5H13",
};

export const CONS = {
  "City streets": "M4 20V10h7M11 20V4h9v16M2.5 20h19M15.5 8h.01M15.5 12h.01M15.5 16h.01M7.5 14h.01M7.5 17h.01",
  "Parking lots": "M5 4h14v16H5zM10 16.5v-9h3a2.6 2.6 0 0 1 0 5.2h-3",
  "Main roads": "M6 20 10 4M18 20 14 4M12 5v2.5M12 11v2.5M12 17v2.5",
  "Near highway": CAR,
  "Dull views": VIEW + NO,
  "No destination": FLAG + NO,
  "Little shade": "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5V4M12 20v1.5M5.3 5.3l1 1M17.7 17.7l1 1M2.5 12H4M20 12h1.5M5.3 18.7l1-1M17.7 6.3l1-1",
  "Loud": SPEAKER + "M15 9a4.5 4.5 0 0 1 0 6M18 6a9 9 0 0 1 0 12",
  "Crowded": "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6M16 4.5a3.5 3.5 0 0 1 0 6M18 14.5c2.2.8 3.5 2.7 3.5 5.5",
  "Many stoplights": LIGHTS,
  "Hilly": "M2.5 18.5c5 0 5.5-11 9.5-11s4.5 11 9.5 11",
  "Hard to follow": "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.1.9-1.1 1.7M12 16.7h.01",
  "Long trip": "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2",
  "Tricky transit": "M12 4 2.5 20h19zM12 10v4.5M12 17h.01",
  "No shortcuts": STOP + NO,
  "Hard to extend": "M2.5 12H9M6 8.5 9.5 12 6 15.5M21.5 12H15M18 8.5 14.5 12l3.5 3.5M12 5v14",
  "Out and back": "M4 10a5 5 0 0 1 5-5h10M16 2l3 3-3 3M20 14a5 5 0 0 1-5 5H5M8 22l-3-3 3-3",
};

// Words that have changed. Runs saved with an old one show the new one, and
// null means it's gone.
const CHANGED = { "Midpoints": "Shortcuts", "No midpoints": "No shortcuts", "Extendable": "Easy to extend", "Can be a loop": "Works as a loop", "Close by": null, "Close to home": null, "Repetitive": "Out and back", "Vintage trolley": null };

export const current = (tags) => tags?.map((t) => (t in CHANGED ? CHANGED[t] : t)).filter(Boolean);
