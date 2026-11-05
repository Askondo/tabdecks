# Detection first: reliable auto beat/downbeat, then beatmatching

- **Date:** 2026-11-05
- **Source:** user, after the 2026-11-05 QA pass
- **Status:** accepted (split into the BACKLOG feature lines that link here)

## In the user's words (translated where needed)

- "Many problems come from bad detection of the downbeat. We must give the user an intuitive way to
  determine the downbeat and change it quickly. The workflow should be: load → determine the downbeat
  correctly (guided, automatic) → then correct phase → then mix."
- "We want intuitive, easy auto beat detection allowing us to focus on looping and manipulating a
  circular audio buffer… mixing and syncing is secondary. The detection is key. If we want to outperform
  our competitors we have to make things better. Think of unusual ways to circumvent the regular
  transient detection… For a human it is easy to understand phrases from the waveform/heatmap, so
  machines should be able to do so too."
- "It's really about mixing music in the end. The process of how we tackle it should focus on these
  basics so that from there we can take care of beatmatching." No ML for now.
- "We don't need to engage with the content right away. It's a matter of selling it to the user. Once we
  started a session we have a buffer of a few seconds to work with… keep live mode on at start but allow
  or guide the user to jump back in time, maybe even to an already detected phase."
- Usually playback in the tab starts a few seconds before the deck is loaded. People will throw all kinds
  of material at it, but it should work with techno first.

## Agreed direction

1. Offline test harness on local tracks with Traktor grids (`test-data/`, git-ignored; the owner always
   sets the grid marker on the 1).
2. Better detection without ML: exact BPM from repetition (also fixes the integer-rounded BPM that makes
   bar loops a few ms short), a track-start cue checked against the following pattern, structure
   (self-similarity) votes for the 1, a confidence the UI shows.
3. Prepare-then-play: the deck starts live while analysis runs; "Cue to bar 1" jumps back behind live, so
   the analysis has look-ahead over the playhead; show the remaining lag; tap-the-1 as fallback.
4. Beatmatching on top.

Open: controlling the source page (seek/play) needs a host permission, so it's Critical and deferred.
