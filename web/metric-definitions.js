window.METRIC_DEFINITIONS = {
  winRate: {
    name: 'Win rate',
    tooltip: 'Share of days this boat out-fished every other boat on the same trip that day (most tuna per angler). Days with no tuna don\'t count. Needs 10+ such days.',
  },
  tpaDay: {
    name: 'TPA/Day',
    tooltip: 'Tuna Per Angler per Day. Bluefin, yellowfin, bigeye and albacore caught, divided by anglers and trip days. Boats are ranked on it, so a full day and a 3-day trip compare fairly.',
  },
  rating: {
    name: 'Rating',
    tooltip: 'How this trip compares to the average TPA/Day (tuna) for similar trips (same trip length) over the past 30 days. Above Avg = better than the recent norm.',
  },
  forecastScore: {
    name: 'Forecast Score',
    tooltip: 'Predicted fishing quality 1–10, based on water temperature, wind, swell height, moon phase, and years of historical catch data.',
  },
  topPerformerRate: {
    name: 'Top 25% trips',
    tooltip: 'Share of this boat\'s trips that finished in the top 25% of similar trips (same length, within 3 days, 3+ boats) on tuna per angler per day.',
  },
};
