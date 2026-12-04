// Checks for the people dots: dots are shared out exactly, and only the fewest possible change.
// Run: npx tsx scripts/verify-people-field.ts
import { allot, assign } from "../components/v2/PeopleField";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean) => { console.log(`  ${ok ? "ok  " : "FAIL"} ${name}`); ok ? pass++ : fail++; };
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
const moved = (r: { was: number[]; is: number[] }) => r.is.filter((g, i) => g !== r.was[i]).length;
const count = (a: number[], g: number) => a.filter((x) => x === g).length;

check("dots add up to the total", sum(allot([1, 1, 1], 600)) === 600 && sum(allot([0.2, 7, 31.5], 600)) === 600);
check("shares are kept", allot([50, 30, 20], 600).join() === "300,180,120");
check("nothing to show gives no dots", sum(allot([0, 0], 600)) === 0);
check("negative counts are treated as none", allot([-5, 10], 600).join() === "0,600");
const same = assign([50, 30, 20], [50, 30, 20]);
check("no change moves no dot", moved(same) === 0);
const shift = assign([50, 30, 20], [40, 30, 30]);
check("ten points moving moves 60 of 600 dots", moved(shift) === 60);
check("after the move the groups match the new shares", count(shift.is, 0) === 240 && count(shift.is, 1) === 180 && count(shift.is, 2) === 180);
check("dots only leave groups that shrank", shift.is.every((g, i) => g === shift.was[i] || shift.was[i] === 0));
const flood = assign([1000, 0, 0], [700, 200, 100]);
check("a group that starts empty is filled", count(flood.is, 1) === 120 && count(flood.is, 2) === 60 && moved(flood) === 180);
const two = assign([40, 40, 20], [20, 30, 50]);
check("two shrinking groups feed one growing group", count(two.is, 2) === 300 && moved(two) === 180);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
