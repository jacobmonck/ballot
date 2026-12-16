import { describe, expect, it } from "vitest";
import { formatZoned, fromZoned, isTimeZone, toZoned } from "../src/shared/time";

describe("chapter time", () => {
  it("reads and shows times in the chapter's zone, in winter and summer", () => {
    expect(new Date(fromZoned("2027-01-20T23:59", "America/New_York")).toISOString()).toBe("2027-01-21T04:59:00.000Z");
    expect(new Date(fromZoned("2027-07-20T23:59", "America/New_York")).toISOString()).toBe("2027-07-21T03:59:00.000Z");
    expect(formatZoned(fromZoned("2027-01-20T23:59", "America/New_York"), "America/New_York")).toMatch(
      /Jan 20, 2027.*11:59/,
    );
  });

  it("survives the hours around a clock change", () => {
    for (const local of ["2027-03-14T01:30", "2027-03-14T03:30", "2027-11-07T00:30", "2027-11-07T23:59"]) {
      for (const zone of ["America/New_York", "America/Los_Angeles", "Asia/Kolkata"]) {
        expect(toZoned(fromZoned(local, zone), zone)).toBe(local);
      }
    }
  });

  it("knows a real time zone", () => {
    expect(isTimeZone("America/Chicago")).toBe(true);
    expect(isTimeZone("Texas")).toBe(false);
  });
});
