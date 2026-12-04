// Saved conversations with Gaia. Each answer below was spoken by the live voice model in a real
// session and saved as it was played; the words are the model's own transcript. They let a known
// exchange be heard again at once, with no connection. They are always labelled as recorded, and
// any change to the plan in them is made by the same code a live request runs, at the moment of
// playback, so the map and the refusal ring are never a recording.

export interface RecordedTurn {
  /** What the planner asked. */
  ask: string;
  /** What Gaia said, from the session transcript. */
  say: string;
  /** Path of the saved audio under /public. */
  audio: string;
  /** The plan edit Gaia requested in that turn, run again by code on playback. */
  tool?: { name: string; args: Record<string, unknown> };
}

export interface RecordedTalk {
  id: string;
  /** Area the conversation was held about, as the workspace names it. */
  areaName: string;
  title: string;
  /** ISO date of the session. */
  recordedAt: string;
  turns: RecordedTurn[];
}

export const RECORDED_TALKS: RecordedTalk[] = [
  {
    id: "sg-road",
    areaName: "Jurong East",
    title: "A road by the station",
    recordedAt: "2026-12-04",
    turns: [
      {
        ask: "Build a new road by Jurong East station",
        say: "I did not add the new road because it passes through a building, would emit about 150 tonnes of carbon to build, and offers no carbon or heat savings. Would you like to add a bus stop, a cycle lane, or a shaded walkway instead?",
        audio: "/recorded/gaia/sg-road-1.mp3",
        tool: { name: "add_change", args: { kind: "new_road", where: "Bef Jurong East Stn" } },
      },
      {
        ask: "Why not?",
        say: "It cannot be built there as it obstructs a building and would emit about 150 tonnes of carbon during construction. Furthermore, there are no modelled carbon or heat savings from it.",
        audio: "/recorded/gaia/sg-road-2.mp3",
      },
      {
        ask: "What should I do instead?",
        say: "You could add a bus stop, a cycle lane, or a covered walkway instead. Which one would you prefer to add at this location?",
        audio: "/recorded/gaia/sg-road-3.mp3",
      },
      {
        ask: "Add the shaded walkway.",
        say: "The covered walkway is added, and the plan is modelled to avoid about 699 tonnes of carbon over ten years. However, it is modelled to make heat exposure on walking and cycling routes one percent worse.",
        audio: "/recorded/gaia/sg-road-4.mp3",
        tool: { name: "add_change", args: { kind: "covered_walkway", where: "Bef Jurong East Stn" } },
      },
    ],
  },
];

export const recordedTalkFor = (areaName: string): RecordedTalk | null => RECORDED_TALKS.find((t) => t.areaName === areaName) ?? null;
