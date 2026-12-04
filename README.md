# HELIOS — the world engine for sustainable cities

Say a change to a city in plain words and watch a living city react, with every number shown as a range, checked against the law, put to a resident vote and tied to proof.

## Contents

- [What it is](#what-it-is)
- [The problem](#the-problem)
- [How it works](#how-it-works)
- [Built on Google](#built-on-google)
- [Full feature list](#full-feature-list)
- [Places](#places)
- [Accessibility highlights](#accessibility-highlights)
- [Repository structure](#repository-structure)
- [Run locally](#run-locally)

## What it is

HELIOS is a world engine for sustainable cities. A planner says a change in plain words ("add a bus stop here", "put EV chargers at this car park") and watches a living city react: who switches from car to bus, how much carbon is avoided over ten years, what it costs per tonne, and whether it survives haze, a fare rise or an oil shock. Every number is a range, checked against the law, put to a resident vote, and tied to proof before any money is released. One city decision is ten separate jobs today. HELIOS puts all ten in one world, across Singapore, Thailand, India and Vietnam, in 13 languages, with support for blind users and a head-controlled pointer.

How Google powers it:

- Gemini reads instructions, headlines and site photos. Gemini Live is the voice. Gemini speech reads results aloud in 13 languages.
- Gemma: Gemma 3 (270M) was fine-tuned in 69 minutes on a laptop, so the assistant keeps working without a large model.
- Google Maps 3D is the city. The Solar API reads every roof. Earth Engine supplies satellite flood maps.
- Cloud Run runs the app and the engine. Firestore stores resident votes safely when many arrive at once. BigQuery keeps the decision log. Model Armor screens public input. ADK runs the agent team.

The simulation itself is transparent maths, not a language model: the AI is the voice, the maths is the brain.

| Gemini and Gemma (the voice) | The engine (the brain) |
|---|---|
| Understands a spoken or typed instruction | Runs the city year by year, 2026 to 2036 |
| Turns a headline into an event | Works out who switches to bus, train, bike |
| Reads a site photo | Gives every number as a range |
| Speaks the answer in 13 languages | Refuses changes that break its rules |
| Drafts the notice, brief and proposal | Same plan in, same answer out, every time |

## The problem

One city decision is ten separate jobs, usually done by separate offices with separate tools:

| # | Job | What it means |
|---|---|---|
| 1 | Find | Locate where the problem is |
| 2 | Diagnose | Understand what is wrong before any plan |
| 3 | Test | Simulate the change and how people react |
| 4 | Comply | Check it against the rules and the law |
| 5 | Fund | Match grants and finance |
| 6 | Ask | Consult residents |
| 7 | Source | Find and check suppliers |
| 8 | Check | Screen the site and the evidence |
| 9 | Prove | Verify that it was built and works |
| 10 | Pay | Release money on proof and approval |

HELIOS puts all ten in one world, and records each step on a decision passport.

## How it works

From a spoken instruction to the city reacting, in seven steps:

1. **Voice.** Gemini Live hears "add a bus stop here".
2. **Tool choice.** The model's only job is to choose a tool: "add change, bus stop, at this place". The fine-tuned Gemma can do this step instead.
3. **Code checks.** Code finds the place, moves the stop to the kerb, checks the site and the rules, and checks the size is inside allowed limits.
4. **Instant estimate.** The fast plan scorer answers before the full run finishes.
5. **Ten-year run, twice.** The engine runs the city ten years forward with and without the change, many times over for the range.
6. **The world reacts.** People who switched are ringed on the map. Numbers update.
7. **Guarded answer.** Gemini words the result aloud. Any sentence with a number the engine did not produce is thrown away first.

A headline works the same way: headline, which variable, how much inside limits, then the world re-runs.

## Built on Google

| Google product | Its job in HELIOS |
|---|---|
| Gemini | Reads instructions, headlines and site photos |
| Gemini Live | The live voice assistant |
| Gemini speech | Reads results aloud in the chosen language |
| Gemma (fine-tuned) | Gemma 3 270M, fully fine-tuned on 6,000 plan instructions in 69 minutes on a laptop and served as a private Cloud Run service; reads an instruction into a tool call and is the fallback when Gemini is down |
| Maps 3D | The 3D city, with the plan's objects drawn in it at true scale |
| Solar API | Per-roof size, yield and suggested panel positions |
| Earth Engine | Satellite flood extent and flood history |
| Cloud Run | Runs the web service and the engine |
| Firestore | Resident votes and reports, with conditional writes so two votes arriving together are both counted |
| BigQuery | Queryable log of decisions, with a cost cap on every query |
| Cloud Storage | Files and evidence |
| Model Armor | Screens typed and fetched public text |
| ADK | Runs the agent team |

## Full feature list

Scores are taken from the project's own model cards. "Sandbox" means PayPal's test system.

### 1. Our own trained and fitted models

| Feature | Detail |
|---|---|
| Fine-tuned small language model | Gemma 3 270M, fully fine-tuned on 6,000 plan instructions (69 minutes on a laptop). Reads "add a cycle lane from A to B" into a tool call. 61 of 72 held out, 98 of 188 on the hard set. Live in the chat as a tick box and as the fallback when Gemini is down. Private cloud service that sleeps when idle; 4 to 6 s a reply live, 0.5 s on a laptop |
| In-browser instruction reader | Classic text model, under a millisecond, 72 of 72 held out, 95 of 188 hard set |
| Hard test set for the chat | 188 hand-written instructions in 11 categories with leak checks; live Gemini route scores 135 of 188 |
| Fast plan scorer | Gradient-boosted model (500 trees, 85 features) trained on 3,200 full engine runs, tested on 800 unseen; ranks options before the full run |
| Travel choice model, fitted | Nested logit fitted to census travel-to-work tables by planning area, checked on areas held out |
| India travel fit | 10 Indian cities fitted to the 2025-26 national household travel survey |
| Travel back-tests | Run against real fare changes and metro openings |
| Harvest forecast | District yield forecast for India, back-tested 2008 to 2024 |
| Harvest range model | Calibrated range; 80% range held the real figure 83.5% of the time on 7,716 held-out district-years |
| Forecast against Google TimesFM | The harvest forecast scored against Google's TimesFM and three simple baselines, losses shown |
| Where the forecast was wrong | A map of past misses by district and year |
| Household calibration | Food model's household settings checked against national survey tables, 699 rows |
| Measured price response | Retail rice and wheat prices against harvest, 29 states, 2004 to 2022 |
| Mid-season satellite update | Tests whether satellite greenness improves the forecast |
| Roof type reader | Reads roof type from a satellite image |
| Adoption curves | Bass diffusion curves estimated for solar and electric vehicles |
| Local large model | Gemma served on the machine for rule drafting and resident voices, with a hosted fallback |

### 2. Simulation engines

| Feature | Detail |
|---|---|
| District engine (Singapore) | Year by year 2026 to 2036, with and without the plan, 55 planning areas |
| Policy pathways | The city changes on its own each year under Singapore Green Plan pathways; the plan is measured against that |
| Access model | How long residents take to reach a bus stop or station, and how that changes with a new stop or link |
| Whole-island living world | Every building in Singapore drawn; traffic and people move on real routes |
| Flood solver | Water routed over a terrain grid hour by hour from rain, river inflow and drainage |
| Flood re-runs | Hat Yai November 2025 and Kerala August 2018, checked against satellite flood maps and river gauges |
| Flood what-ifs | Detention basin, wider channel, permeable ground |
| People in a flood | Who leaves, walks out, waits upstairs, needs a boat; by warning channel and lead time |
| Flood and food access | How many people cannot reach a ration shop, and how much grain is cut off |
| Flood to food chain | Fields, harvest, rice price, food within reach, what people do; each step with a range |
| Food engine (India) | Harvest, price, households cutting meals, children at risk, by district |
| Food decision search | Adds whichever decision protects the most people per rupee until the money runs out |
| City food access under a warning | Who loses reach to a food shop in a heat or heavy-rain warning |
| Singapore food imports | Five everyday foods: what a source country cutting exports does, drawn as arcs on a map |
| Rooftop and building farms | How much of its residents' vegetables a building could grow, yield and cost |
| City travel what-if | Seven ways of travelling including motorcycles and auto-rickshaws; fares, fuel, new rail, electric two- and three-wheelers |
| Rooftop solar | Per-roof size, yield, payback and carbon for Bangkok and Indian cities; draw a roof where there is no data |
| Panel layout on the roof | Google's suggested panel positions drawn on the roof |
| Roof before and after picture | An AI-edited aerial picture of the roof with panels on it |
| Aerial fly-by | A fly-by video of the building where Google has one |
| Site context | Air, heat and surroundings for the chosen site, with street view |
| Hourly solar output | Temperature-corrected, hour by hour |
| Site energy dispatch | Hour-by-hour optimiser for rooftop solar, battery and flexible EV charging at one site |
| Charger sizing | Queueing model for how many chargers a site needs |
| Haze | Smoke haze as an event; cuts solar yield and changes travel |
| Street shade and heat stress | Building shadows on each street hour by hour, and felt heat for a pedestrian in sun and shade |
| Hanoi EV charging | Sites, charging hours, grid carbon on a coal-heavy grid; where charging coverage is missing |
| Hanoi ring-road ban | What a petrol motorcycle ban inside the ring road does |
| Hanoi charger portfolio | Picks the set of charging sites that does most under a budget |
| Hanoi site analysis | Street view and satellite of a candidate site read by a vision model |
| India urban sandbox | One site in an Indian city: heat, flooding and rooftops by ward |
| India early warning | Heat and heavy-rain warning grid for India, summarised for a place |

### 3. Events you can inject

| Feature | Detail |
|---|---|
| Event physics | Heatwave, monsoon, oil price spike, pandemic, grid carbon spike, haze, new rail loop, each as multipliers on the same world |
| Real news events | Singapore fares up 7% from 26 Dec 2026; September 2026 haze |
| Live haze reading | Today's air reading applied as an event |
| News to event | A pasted headline becomes a validated event |
| Break my plan | Every event and every pair of events run against the plan |

### 4. Uncertainty and decision maths

| Feature | Detail |
|---|---|
| Uncertainty band | Repeated draws over assumed values; every headline number shown as a range |
| Full re-simulation draws | The real agent simulation re-run for every draw |
| Repeatable randomness | The same plan always gets the same band |
| Structured sampling | Latin Hypercube sampling with correlated inputs |
| Global sensitivity | Which inputs drive the answer across the whole range (Sobol, on a statistical stand-in for the simulator) |
| Sensitivity chart | Which single assumption moves the answer most |
| Value of information | The formal fund, study or defer gate: is more study worth its cost |
| Risk-aware portfolio | Picks a package under a budget that limits the bad tail, not just the average |
| Trade-off chart | Carbon, heat and cost plotted without collapsing them into one score |
| Rank stability | Re-ranks the top options under other behaviour settings |
| Welfare check | Who gains and loses time and money under a change |
| Finance | Cost, payback, benefit to cost; verdict by cost per tonne |
| Carbon price what-if | Changes cost per tonne and payback |
| Fleet card | Turns charging energy into a named fleet: how many vehicles, how far a day |
| Embodied carbon | Carbon emitted to build each change, set against what it saves |
| Regrettable-substitution check | A change that emits more to build than it saves, with no other benefit, is refused |
| Material passport | What each change is made of, how much is recoverable, end of life |
| Grid readiness screen | Flags charger or solar loads that usually need a substation review |
| Effect limits | A change or event outside allowed ranges is refused with a clear message |

### 5. Building a plan

| Feature | Detail |
|---|---|
| 20 kinds of change | Cycle lane, covered walkway, trees, bus priority, bus stop, MRT station, link bridge, mobility hub, car-free zone, congestion zone, road to green, new road, walk link, mixed use, solar, EV charging, battery, rooftop farm, fare change, model-suggested EV sites |
| Draw on the 3D map | Point, path or zone |
| Say what an object does | After drawing, pick what the object does; its effects are built from those choices, not from a fixed menu |
| Chat editing | "Raise bus fares by 10%" becomes a change; add, move, resize, retime, remove, undo, redo |
| Any sentence to a change | Free text turned into a simulable change |
| Live voice assistant | Talk to the city: adds changes, runs events, reads results aloud |
| Suggest changes | The optimiser proposes changes and scores each under a budget |
| Find a plan | Budgeted search for the changes that reach a goal |
| Three plans for one budget | Safe, Balanced and Stretch |
| Budget game | Residents split a budget on their phone; the room's plan is compared with the search's plan |
| Headline to simulation | Paste a news story, get the matching change or event |
| Tabletop city | Print a map, place coloured tokens, a camera reads them into the plan |
| Instant estimate | Fast model answers before the full run finishes |
| Automatic routing | A line that cannot be built as drawn is moved onto a street; points go to the kerb |
| Model-suggested EV zones | Recommended charging zones for an area |
| Compare plan A and plan B | Side by side |
| Carry a plan to another city | A Singapore plan scored in an Indian city |
| Plan history | Earlier versions of the plan, one click back |
| Diagnosis | Where the area's problems are before any plan |
| Nine-step side panel | The work runs as nine numbered steps, one main screen each, with other tools under "Also here"; the panel edge can be dragged to resize |
| Spotlight guide | Points at each control in turn and moves on when it is pressed |

### 6. Seeing people and the city react

| Feature | Detail |
|---|---|
| 3D city | Google 3D map with the plan's objects drawn in it at true scale, changing by year |
| People on the corridors | Moving on real streets and rail, coloured by how they travel |
| People dots, one standard | Singapore, city travel, flood, food: one dot is a stated number of people, colour is what they do, a ring marks who changed |
| People on the map | Flood, city travel and food maps show who changed, on the map itself |
| Year captions | The time-lapse narrated year by year |
| 24 simulated residents | A sample of a synthetic population reacts in words |
| Ask a building | Ask any building about the plan; answered from a fixed list of facts |
| Simulated town hall | Five residents whose stance is decided by rules, not by the AI |
| My block | Find a building by postal code, address or name; what the plan means for it |
| Click any building | Any building in Singapore: solar what-if from its measured roof, and its Green Mark standing |
| Who benefits | Seniors and low-income households counted separately |
| Public sentiment score | Stored public discussion looked up for each kind of change |
| Nature layers | Tree cover, green and blue space, biodiversity |
| Heat layer | Shade and felt heat by street |
| Country hand-off | The 3D globe flies from one country to the next |

### 7. Compliance and rules

| Feature | Detail |
|---|---|
| Rule engine | Rules are data files citing law and clause; applied to every change, building and vehicle |
| Carbon tax, in law | Carbon Pricing Act 2018 |
| Carbon tax, proposed | The stated 2030 trajectory as a second scenario |
| What flips if policy changes | A facility's tax, the carbon cost in electricity bills and the plan's cost per tonne under each carbon price |
| Green Mark 2021 | Energy-use tier and the energy labels that follow |
| Vehicle Emissions Scheme 2026-27 | Rebate or surcharge band |
| EV Charging Act 2022 | Which charger works need approval |
| Energy efficiency rules 2026 | Buildings in scope |
| Climate reporting roadmap | Who must report and from when |
| Singapore-Asia Taxonomy 2023 | Green, amber or neither |
| Carbon value of a plan | Avoided tonnes priced under each scenario |
| Carbon accounting | Scope 1 and 2 for a building or portfolio (GHG Protocol method) |
| Draft climate disclosure | Built from that accounting |
| Rules desk | A local model drafts rules from the policy PDF page by page; a person reviews and promotes |
| Two independent readings | The model's reading reconciled with the hand-encoded rule; disagreements queued for a person |
| Worked examples as tests | A promoted rule must carry at least three |
| Nature and physical-risk screen | Per building, against stated thresholds (TNFD "Locate" step) |
| Site and rules check | Boundaries, roads, roofs, slopes, on every change as it is placed |

### 8. Supplier checks (KYC-style)

| Feature | Detail |
|---|---|
| Supplier directory | 58 suppliers in Singapore, Bangkok and Hanoi, tagged verified, partial or indicative |
| Press and web search | Only statements tied to a returned source are kept |
| No source, no points | A finding without a source link adds nothing |
| Scored by fixed rules | 14 published rules: certification, public-sector work, independent confirmation, adverse reports |
| Adverse reports | Fines, lawsuits and recalls cut the score; fraud, corruption, debarment or insolvency always goes to a person |
| Bands and confidence | Proceed, proceed with conditions, refer; confidence worked out apart from the score |
| A person decides | Recorded against the change and shown on the passport |
| Circular filter | Take-back, second-life reuse or recycled content |
| Stated limits | Says plainly it is not a sanctions, legal or credit check |

### 9. Trust, guardrails and records

| Feature | Detail |
|---|---|
| Number guard | AI text stating a number the engine did not produce is thrown away |
| Number guard on speech | The same check on the voice assistant's spoken answers |
| Translation number check | Translation rejected if any number differs |
| Basis tags | Every figure marked measured, modelled or assumed |
| Is this plan any good? | Plain verdict, what was caught, what the model cannot see |
| Independent challenger | Fixed attacks on the plan's assumptions |
| Failure gallery | Deliberately bad changes, showing which the tool refuses and which it misses |
| Back-test | The engine run against real measured outcomes |
| Checked against official figures | The model's settings and outputs beside measured Singapore figures, each marked direct, conservative or directional |
| Evidence page | Every measured test in one place, misses left in |
| Open Stack page | Each paid sustainability product, what HELIOS does instead from open data, where paying is still justified |
| Glossary | Plain meaning of every term |
| Public text screening | Google Model Armor screens typed and fetched text, on the web app and the agent team |
| Recorded answers | Slow AI answers are run once for real, saved, and replayed instantly, marked as recorded; also used when the model is down |
| Approval record | Every plan an agent team proposes waits for a person; the decision is stored |
| Second copy in BigQuery | Decisions and accepted reports copied to a queryable log, no personal data |
| Query cost ceiling | Every BigQuery query carries a cap on what it can bill |
| Guard log | Running list of every number check in the session |
| Photo evidence checks | Exact and near-copy fingerprints, reuse, capture time and position, "photo of a screen" signals |
| Data provenance registry | Every fetched source records where it came from, when, and how fresh |
| Engine self-test | A route that re-runs the engine's own sanity checks |

### 10. Asking residents

| Feature | Detail |
|---|---|
| Scan and vote | QR code, vote on each change |
| Votes and reports in Firestore | Each shared plan and each resident report is one Firestore record, shared by every copy of the service. A vote is written only if the record has not changed since it was read, so two votes arriving together cannot overwrite each other. Old records expire by themselves |
| Resident notice | Plain-language notice written by code from the plan |
| Directed tour | Captioned fly-through, recordable |
| Resident flood and heat reports | Photo, depth, position; a person checks before they count |
| Report poster | Printable poster with a QR code to the report form |
| Spoken questions about a place | Asked by voice, answered from stored facts only |

### 11. Languages

| Feature | Detail |
|---|---|
| 13 languages on the web | English, Mandarin, Malay, Tamil, Hindi, Vietnamese, Thai, Marathi, Bengali, Telugu, Kannada, Malayalam, Gujarati |
| Numbers read across scripts | "1,240", "१,२४०" and "๑,๒๔๐" are the same number |
| Officer can correct a translation | Before it is sent |
| Read aloud | Gemini text-to-speech in the chosen language |
| Alerts in your language | Resident picks a language with a button in Telegram |
| Voice-note alerts | An alert sent as a Telegram voice note |
| Phone app in 6 languages | English, Hindi, Tamil, Thai, Malay, Mandarin |

### 12. Accessibility

| Feature | Detail | Where |
|---|---|---|
| Blind and low-vision: map in words | A written description of the map: each change, where it is, how big, when built, and the headline results. Each change is a button that selects it | Singapore workspace |
| Spoken updates | A screen reader is told when a change is added or removed and when new results arrive | Singapore workspace |
| Audio description | The tour describes each stop aloud, names nearby places, with a transcript | Singapore workspace |
| Skip links | Jump to the plan, the results or the map description | Singapore workspace |
| Named maps | Flood, travel, food and Hanoi maps carry a name a screen reader can read | Other pages |
| Colour-blind palette | Map and legend switch together | Singapore workspace |
| Readable side panel | Small and faint text in the side panel is enlarged and brightened | Singapore workspace |
| Text contrast | Faint text is at least 4.5 to 1 against the background | Every page |
| Keyboard focus ring | Two pixels wide, visible on every control | Every page |
| Tab strips | Follow the standard keyboard pattern: arrows, Home, End | Singapore workspace |
| Top bar that fits | The command bar measures itself and shortens labels or drops items until nothing is cut off | Singapore workspace |
| Every control has a name | No unnamed button or unlabelled field found on the eight pages checked | Every page checked |
| Accessibility settings panel | One button on every page: text size, contrast and the head pointer. Choices are kept on the device | Every page |
| Text size | Four steps up to 1.5 times; the smallest labels grow the most | Every page |
| High contrast | No faint text, stronger edges, solid panels, a thick yellow focus ring | Every page |
| Head pointer | Move a pointer by turning your head; a camera reads the face on the device (MediaPipe), nothing is sent or saved | Every page |
| Rest to press | Holding the pointer on a button for a set time presses it; a ring fills to show progress | Every page |
| Snap to buttons | The pointer takes the nearest button, and keeps it until another is clearly nearer | Every page |
| Tremor smoothing | A filter holds a still pointer steady and frees up when the head moves quickly; a 6 px shake is cut to under 2 px in the checks | Every page |
| Long blink to press | Optional; ordinary blinks and winks are ignored | Every page |
| Edge scrolling | Resting at the top or bottom of the screen scrolls | Every page |
| Other trackers | A switch device or eye tracker can drive the same pointer | Every page |
| Reduced motion | Respected on the web tour, people dots and phone app | Web and phone |
| Phone: screen reader mode | Press-and-hold becomes tap to start, tap to stop; changes announced | Phone app |
| Phone: large targets and contrast | Every control at least 48 pt with a label; text contrast measured at 7.2 to 1 or better in both light and dark | Phone app |
| Voice or typing, always both | Every spoken route has a typed one and every spoken answer has text | Web and phone |
| Low literacy | Photo and voice-note reports, no typing needed | Web and phone |
| No signal | Reports and alerts kept on the phone and sent later | Phone app |

### 13. Delivering the decision

| Feature | Detail |
|---|---|
| Decision passport | Nine stamps: Said, Seen, Tested, Cleared, Asked, Sourced, Applied, Verified, Paid |
| Next-step button | Names the next unfinished step and opens it |
| Decision brief | Fund, fund with conditions, study or defer, with reasons, phasing, grants, suppliers, monitoring plan |
| PowerPoint generator | The brief as a real .pptx deck, built in the browser with no outside call |
| Feasibility report | For any change, with site imagery; printable |
| Written proposal | A full proposal drafted from the plan's figures |
| Funding matcher | Grants and finance instruments for each kind of change in Singapore, Bangkok and Hanoi |
| Funding application helper | Drafts a grant application; a person sends it |
| Funding form agent | Reads any grant form's page (every label, type, choice and limit), fills it from the plan's and the simulation's facts, and stops before Submit with what is left for a person |
| Farm tender practice form | A practice copy of a rooftop farm tender, with drafted answers |
| Was it built? | Site photo read by two independent readers that must agree |
| Before and after from orbit | Satellite view of a real built site |
| Plan versus reality | Phone at the site draws the plan over the camera |

### 14. Payments (PayPal sandbox)

| Feature | Detail |
|---|---|
| Paid site check | Fee held, a local person photographs the site, paid when the photo passes and you approve |
| Half now, half on proof | The first half is paid when the check is ordered; the rest is held and paid on proof |
| Automatic payout | When chosen at ordering, the checker is paid without a click once every gate passes and both photo readers agree it is built, up to a fixed limit; anything else waits for a person |
| Priced by formula | Fee set by code from the kind and size of the change |
| Outcome contract | Budget in tranches: built, then working on later visits; each released on proof and approval |
| Pay on trigger | A food-shortage rule holds money; when it fires a person approves and the payee is paid |
| Food site check | Pay a local person to photograph that a ration shop is open |
| Payee safeguards | The model returns a verdict only; code and a person set amount, payee and state |
| Simulated mode | Without sandbox keys every record is marked "simulated" |

### 15. AR and 3D

| Feature | Detail |
|---|---|
| AR on a table | The plan and surrounding blocks at 1:500 through a phone, from a QR code |
| Android AR | Chrome on phones with Google's AR service; others see the 3D model |
| iPhone AR | Apple Quick Look |
| Own 3D file writer | The AR model is written by our own code, no outside library |
| 3D flood water | Depth as columns, with height exaggeration |
| True-scale 3D objects | Each kind of change has its own model |

### 16. Phone app (HELIOS Field)

| Feature | Detail |
|---|---|
| One app, iPhone and Android | Expo |
| Report | Flood or heat, with photo, one-minute voice note and position |
| Offline outbox | Queued reports retry with growing waits until sent |
| Alerts | For your place, in your language, read aloud, kept offline |
| Verify | Officer photographs a site for the built check; the photo is not kept |
| Ask | Hold to talk, spoken answer with sources |
| Roles | Resident or officer |
| Settings and privacy | Language, place, role; a privacy screen |
| Paid jobs | Open a site-check link or code, take the photo in the app within the site's time window with location, upload it and follow it until it is paid |
| Resident vote | Read and cast votes on a shared plan |
| Same look as the site | Shared dark theme and components; links to the live site |

### 17. Warnings and watch

| Feature | Detail |
|---|---|
| Alerts over Telegram | Drafted by code from facts, approved by an officer, then sent |
| Warning rule design | Heat and heavy-rain triggers tuned against the past record |
| Food shortage triggers | With lead time, tuning and past hit record |
| Lead-time table | How good the forecast is and how early |
| Pre-position plan | Decisions in households and tonnes |
| Daily news watch | One grounded press search per area per day |
| Live flood conditions | River level, rain forecast and official alerts for the place |
| Satellite flood extent and history | Radar extent and past floods from two public satellite records (Google Earth Engine) |
| Live market prices | Indian mandi prices |
| Live air quality | Singapore, Bangkok, Delhi |

### 18. Agents and integration

| Feature | Detail |
|---|---|
| Agent team (Google ADK) | Planner, red team, librarian, news scout and shock parser under one lead agent |
| Data Librarian | Finds and cites any of 7,489 public Singapore datasets |
| Agent Studio | Tell the agents an idea; they build and test it on the live city, streamed |
| Nine named agents in the web app | Plan assistant, agent studio, challenger, break-my-plan tester, town hall, supplier screener, news watcher, rule drafter, flood narrator |
| Agent evaluations | Golden questions and a news-to-event test set run against the engine |
| Agents never invent numbers | Every number in an answer must trace to a tool result; overclaiming is flagged |
| Tool server for other AI agents (MCP) | List areas, simulate, check rules, read the food forecast |
| Google stack | Gemini, Gemini Live, Gemini speech, Maps 3D, Solar, Earth Engine, Firestore, BigQuery, Cloud Storage, Cloud Run, Model Armor, ADK, Gemma |

## Places

| Place | What is there |
|---|---|
| Globe | Pick a country and fly in |
| Singapore | Full workspace, 55 planning areas |
| Thailand | Rooftop solar, Hat Yai flood, city travel |
| India | Cities and rooftops, food by district, Kerala flood, city travel, urban sandbox |
| Vietnam | EV charging in Hanoi, city travel |
| Landmark examples | Stored solar studies of named buildings with a before and after image and a written proposal |

## Accessibility highlights

- **For people who cannot see the map:** the map in words, spoken updates for screen readers, and an audio-described tour with a transcript.
- **For people who cannot use their hands:** a head pointer with rest to press, snap to buttons, tremor smoothing and optional long blink. The camera picture is read on the device; nothing is sent or saved.
- **For people who do not read English:** 13 languages on the web and 6 in the phone app, voice or typing always both, and photo and voice-note reports that need no typing.
- **On every page:** one accessibility settings button for text size, high contrast and the head pointer, a visible keyboard focus ring, and a colour-blind palette on the Singapore workspace.
- **In the field:** one phone app for iPhone and Android with large targets, a screen reader mode, and reports and alerts kept on the phone when there is no signal.

The complete list is in [section 12](#12-accessibility) above.

## Repository structure

- `web/`: Next.js app, API routes, simulation logic, configuration and runtime datasets.
- `engine/`: Python (FastAPI) calculation API and AI agents.
- `ml/`: model training, calibration and export code (instruction reader, flood, food prices and yields, roof change, satellite updates, travel surrogate).
- `mobile/`: HELIOS Field phone app (Expo, iPhone and Android).
- `scripts/`: optional local language-model launcher.

## Run locally

Requires Node.js 22+ and Python 3.11.

```bash
npm run install:web
cp web/.env.example web/.env.local   # add your own Google Maps, Solar and Gemini keys
npm run dev                          # http://localhost:3000
```

For the calculation engine, install `engine/requirements.txt` in a virtual environment, then run `npm run engine`.

For the phone app, run `npm ci` and `npx expo start` in `mobile/`, and set the site address in the app's settings (see `mobile/README.md`).

API credentials and optional model weights are supplied separately.
