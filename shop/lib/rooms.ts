// The rooms a map can hang in: real photographs, and where the camera stood for each.
//
// f is the focal length and eye the point straight ahead of the camera, both in pixels of a
// photo `width` wide. turn is how far the wall swings away from face-on (degrees) and away how
// far off it is (cm). They were worked out from things of known size in each photo, named in
// `scale`, so a map is drawn as big as it would really be, give or take about 5%.
// at is where the middle of a map hangs, in cm from eye (right, down); low is the furthest
// down its bottom edge may come, and lowWide the same for maps over 100 cm wide.
// throws is which way shadows fall, in cm for each cm off the wall. shadow is how dark they are.
// white is how bright white paper would look on that wall.
export type Room = {
  slug: string; name: string; width: number; f: number; eye: [number, number]; turn: number; away: number
  at: [number, number]; low?: number; lowWide?: number; throws: [number, number]; shadow: number; white: [number, number, number]; scale: string
}
export const ROOMS: Room[] = [
  { slug: 'bright-living-room', name: 'Living room', width: 2000, f: 2004, eye: [500, 993], turn: -45.93, away: 291, at: [-180, -34], low: 16, throws: [1.5, 0.75], shadow: 0.4, white: [240, 237, 233], scale: 'the 40 × 50 inch canvas that hung there, checked against the ceiling, skirting and sofa' },
  { slug: 'fireplace', name: 'Fireplace', width: 2080, f: 2057, eye: [1044, 1073], turn: 0, away: 320, at: [0, -52], low: -15.5, lowWide: -49, throws: [0.4, 1.5], shadow: 0.4, white: [197, 198, 192], scale: 'the screws of the light switch, a standard 96.8 mm apart' },
  { slug: 'hallway', name: 'Hallway', width: 2400, f: 5000, eye: [1200, 956], turn: 38.67, away: 367, at: [265, -7], throws: [-1.5, 1.2], shadow: 0.4, white: [211, 208, 204], scale: 'the door, a standard 203 cm high' },
  { slug: 'front-hall', name: 'Front hall', width: 2080, f: 3110, eye: [1000, 800], turn: 0, away: 524, at: [0, -48], throws: [-1.8, 0.9], shadow: 0.42, white: [202, 204, 202], scale: 'the screws of the light switch, checked against the door handle and floor vent' },
  { slug: 'living-room', name: 'Sunny corner', width: 2400, f: 3500, eye: [1200, 1500], turn: 0, away: 486, at: [-64.6, -97], throws: [-1.7, 1.1], shadow: 0.42, white: [232, 231, 236], scale: 'the internet box on the floor, 24.5 cm wide' },
]
