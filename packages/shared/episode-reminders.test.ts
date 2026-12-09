import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  MAX_REMINDERS,
  airingThisWeek,
  describeShowDay,
  planReminders,
  type UpcomingEpisode,
} from "./episode-reminders"

// Reminders are built in local time, so pin a zone to keep the expected
// instants fixed. The runner gives each file its own process.
process.env.TZ = "America/Los_Angeles"

const NOW = new Date(2026, 11, 8, 12, 0) // 8 Dec 2026, noon local

function episode(overrides: Partial<UpcomingEpisode> = {}): UpcomingEpisode {
  return {
    showId: "show-a",
    showName: "MobLand",
    posterPath: "/mobland.jpg",
    season: 1,
    episode: 3,
    name: "Jigsaw Puzzle",
    airDate: "2026-12-10",
    reminders: true,
    ...overrides,
  }
}

describe("planReminders", () => {
  it("reminds at 9am local on the air date", () => {
    const [reminder] = planReminders([episode()], NOW)

    assert.equal(reminder.id, "episode:show-a:2026-12-10")
    assert.equal(reminder.showId, "show-a")
    assert.equal(reminder.title, "MobLand")
    assert.equal(reminder.body, 'New episode today: S1 E3 "Jigsaw Puzzle"')
    assert.deepEqual(reminder.fireAt, new Date(2026, 11, 10, 9, 0))
  })

  it("leaves out a placeholder episode name", () => {
    const [reminder] = planReminders([episode({ name: "Episode 3" })], NOW)
    assert.equal(reminder.body, "New episode today: S1 E3")
  })

  it("leaves out a missing episode name", () => {
    const [reminder] = planReminders([episode({ name: null })], NOW)
    assert.equal(reminder.body, "New episode today: S1 E3")
  })

  it("sends one reminder for a run of episodes released together", () => {
    const drop = [3, 1, 2].map((n) =>
      episode({ episode: n, name: `Part ${n}` })
    )
    const reminders = planReminders(drop, NOW)

    assert.equal(reminders.length, 1)
    assert.equal(reminders[0].body, "3 new episodes today: S1 E1–E3")
  })

  it("counts rather than ranges episodes that aren't consecutive", () => {
    const reminders = planReminders(
      [episode({ episode: 1 }), episode({ episode: 4 })],
      NOW
    )
    assert.equal(reminders[0].body, "2 new episodes today")
  })

  it("keeps different shows on the same day apart, in name order", () => {
    const reminders = planReminders(
      [
        episode({ showId: "show-b", showName: "Stick" }),
        episode({ showId: "show-c", showName: "Andor" }),
      ],
      NOW
    )
    assert.deepEqual(
      reminders.map((r) => r.title),
      ["Andor", "Stick"]
    )
  })

  it("orders reminders by when they go off", () => {
    const reminders = planReminders(
      [
        episode({ showId: "late", airDate: "2026-12-20" }),
        episode({ showId: "soon", airDate: "2026-12-09" }),
      ],
      NOW
    )
    assert.deepEqual(
      reminders.map((r) => r.showId),
      ["soon", "late"]
    )
  })

  it("skips a reminder whose time has passed, so it never fires twice", () => {
    const today = episode({ airDate: "2026-12-08" })
    assert.equal(planReminders([today], NOW).length, 0)

    const earlyMorning = new Date(2026, 11, 8, 8, 0)
    assert.equal(planReminders([today], earlyMorning).length, 1)
  })

  it("ignores episodes beyond the two-week window", () => {
    const reminders = planReminders(
      [
        episode({ showId: "inside", airDate: "2026-12-22" }),
        episode({ showId: "outside", airDate: "2026-12-23" }),
      ],
      NOW
    )
    assert.deepEqual(
      reminders.map((r) => r.showId),
      ["inside"]
    )
  })

  it("keeps the soonest reminders when there are more than iOS allows", () => {
    const many = Array.from({ length: MAX_REMINDERS + 10 }, (_, i) =>
      episode({
        showId: `show-${String(i).padStart(3, "0")}`,
        airDate: i < MAX_REMINDERS ? "2026-12-09" : "2026-12-12",
      })
    )
    const reminders = planReminders(many, NOW)

    assert.equal(reminders.length, MAX_REMINDERS)
    assert.ok(reminders.every((r) => r.fireAt.getDate() === 9))
  })

  it("skips an air date it cannot read", () => {
    assert.equal(planReminders([episode({ airDate: "TBA" })], NOW).length, 0)
  })

  it("plans the same reminders from the same episodes", () => {
    const input = [episode(), episode({ showId: "show-b", episode: 1 })]
    assert.deepEqual(planReminders(input, NOW), planReminders(input, NOW))
  })

  it("plans nothing for a show the user has muted", () => {
    const reminders = planReminders(
      [
        episode({ showId: "muted", reminders: false }),
        episode({ showId: "loud" }),
      ],
      NOW
    )
    assert.deepEqual(
      reminders.map((r) => r.showId),
      ["loud"]
    )
  })
})

describe("describeShowDay", () => {
  const day = (episodes: UpcomingEpisode[]) =>
    airingThisWeek(episodes, NOW)[0].shows[0]

  it("names a single episode when it has a real title", () => {
    assert.equal(describeShowDay(day([episode()])), "S1 E3 · Jigsaw Puzzle")
    for (const placeholder of ["Episode 3", "TBA"]) {
      assert.equal(
        describeShowDay(day([episode({ name: placeholder })])),
        "S1 E3"
      )
    }
  })

  it("ranges a run of episodes and counts them", () => {
    const run = [1, 2, 3].map((n) => episode({ episode: n }))
    assert.equal(describeShowDay(day(run)), "S1 E1–E3 · 3 episodes")
  })

  it("only counts episodes that aren't one run", () => {
    const scattered = [episode({ episode: 1 }), episode({ episode: 5 })]
    assert.equal(describeShowDay(day(scattered)), "2 episodes")
  })
})

describe("airingThisWeek", () => {
  it("groups today through six days out by day, then by show", () => {
    const week = airingThisWeek(
      [
        episode({ showId: "b", showName: "Stick", airDate: "2026-12-08" }),
        episode({ showId: "a", showName: "Andor", airDate: "2026-12-08" }),
        episode({
          showId: "c",
          showName: "Slow Horses",
          airDate: "2026-12-09",
        }),
        episode({ showId: "d", showName: "Severance", airDate: "2026-12-14" }),
      ],
      NOW
    )

    assert.deepEqual(
      week.map((d) => [
        d.airDate,
        d.relativeLabel,
        d.shows.map((s) => s.showName),
      ]),
      [
        ["2026-12-08", "Today", ["Andor", "Stick"]],
        ["2026-12-09", "Tomorrow", ["Slow Horses"]],
        ["2026-12-14", null, ["Severance"]],
      ]
    )
  })

  it("includes today's episodes even after reminder time has passed", () => {
    const evening = new Date(2026, 11, 8, 21, 0)
    assert.equal(
      airingThisWeek([episode({ airDate: "2026-12-08" })], evening).length,
      1
    )
  })

  it("leaves out yesterday and anything a week or more away", () => {
    const week = airingThisWeek(
      [
        episode({ showId: "past", airDate: "2026-12-07" }),
        episode({ showId: "edge", airDate: "2026-12-15" }),
      ],
      NOW
    )
    assert.deepEqual(week, [])
  })

  it("keeps muted shows, since muting reminders isn't unfollowing", () => {
    const week = airingThisWeek([episode({ reminders: false })], NOW)
    assert.equal(week[0].shows[0].reminders, false)
  })

  it("carries the poster for the row", () => {
    const week = airingThisWeek([episode()], NOW)
    assert.equal(week[0].shows[0].posterPath, "/mobland.jpg")
  })
})
