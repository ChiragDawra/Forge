# Simulation and interface

## The idea

A hackathon table seen from above at an angle. The table is a green cutting mat. **Each member's laptop is a laptop on that table**, and its keyboard deck is the floor where its workers stand. In the middle is the **build plate**, where finished work is stacked into one model. The Captain stands beside it at a small drawing board.

This is original to Forge Crew. It also explains the product without words: many laptops, one thing being built.

## Everything on the table means something

| You see | It means |
|---|---|
| A laptop, lid open, screen on | That member is online |
| Name and color on the screen and lid | Who it is |
| Lid half down, "Connection lost" | The grace period runs |
| Lid closed, "Offline" | Offline |
| Yellow flag "MAIN" behind a laptop | This laptop holds the main role |
| A small robot | One worker |
| Color of its chest light | Provider |
| Yellow stripe around its body | Hired for this goal only |
| Robot typing among the keys | Editing files |
| Robot with an open book, at the shelf | Reading or searching |
| Robot at the small terminal | Running a command |
| Three dots above its head | Thinking |
| Robot sitting, "z z z", "Resting until 21:00" | Provider resting after a limit |
| Robot with yellow eyes and a "?" | Waiting for a person or an answer |
| The label above a robot | What it does now, for example the file it edits |
| A brick beside a robot | The task it holds. It grows as the work goes on |
| A brick above the plate, "Merging" | Waiting for its merge |
| Bricks flying from a closed laptop to others | Failover |
| Bricks on the plate | Merged tasks, in the color of who built them |
| Red, wobbling brick | Failed, or being repaired after a merge conflict |
| A brick beside the plate | Failed |
| Dashed outlines on the plate | Tasks still to come |
| Paper plane | A message between workers, people or the Captain |
| Lines appearing on the drawing board | The Captain is planning |

Nothing moves at random to look busy. An idle robot stands, blinks and looks around.

## Where the picture comes from

`TeamView` (the same object on every laptop) + the activity stream → `sim/world.ts` turns changes into goals for each object → `sim/render.ts` draws. The simulation never changes team state. The demo feeds the same path with a scripted team.

A divided task shows as its parts.

## Many laptops, many workers

- The places follow the size of the team and the shape of the window. A phone gets one column, a wide window rows around the plate.
- A laptop has desks for its workers, up to 15, in rows. Its screen lists their names.
- What is drawn depends on the distance. Far away a laptop has one label with "busy / all", and robots are simple figures. Close up they have names and say what they do.
- The progress bar has one piece for each task, in the color of the laptop that does it.
- The demo shows five sizes: 4 people, 1 laptop with 15 workers, 8 × 4, 15 × 4 and 15 × 15.

## Using it

Click a laptop, robot, brick or the Captain to see it in the right panel. Drag to move, scroll to zoom, "Show everything" to go back. Escape clears the selection.

## Look

- **Mat** `#1F6B5A`; in the dark theme `#12342E`.
- **Paper** `#F6F7F4`, ink `#16211E`, muted `#56655F`, line `#D5DBD6`. Dark: `#1A2523`, `#EEF3F0`, `#A5B4AE`.
- **Tape yellow** `#F4C430`: the one main action on a screen, and the main role.
- **Signal** red `#B9321F`, green `#1F7A45`. Dark: `#FF9C8C`, `#7FD6A2`.
- **Members**: fifteen colors, always with the name beside them. From the sixteenth laptop on they repeat.
- Bricolage Grotesque for headings, Instrument Sans for text, Martian Mono for code.
- Panels look like paper on the mat: flat, one soft shadow. No gradients, no glass.
- Light and dark follow the system, with a switch in the top bar.

## Rules

- Every action in the simulation can also be done from the panels and the board, by keyboard.
- The canvas has a text description of the current state for screen readers.
- Reduced motion, as set in the system: objects jump to their place, nothing bobs or flies.
- Smallest text 12 px. File names on the table are 11 px.
- Drawing pauses when the window is hidden.
- Smallest window of the app 960 × 640. The phone page works from 375 pixels.
- Below 760 pixels it is a phone layout, below 1120 a narrow one.

**Speed.** The target is 60 frames per second with 8 laptops and 32 workers. Measured: 61 in the practice run, with one laptop, on one Mac. The largest demo, 15 laptops with 15 workers each, took 4.3 milliseconds of computing per picture there; 60 per second leave 16. Places for up to 15 laptops are tested.
