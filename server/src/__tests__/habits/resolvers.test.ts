import { ErrorCode } from '@cubicecho/server-kit/graphql';
import * as dbSchema from '@ethos/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HABIT_DEFAULTS } from '../../core/defaults.ts';
import { addDays, periodBefore } from '../../habits/periods.ts';
import {
  closeTestDb,
  createClient,
  createTestDb,
  createUser,
  resetTestDb,
  type TestClient,
  type TestDb,
} from '../helpers.ts';

// Recording a day, end to end. The pure rules live in tallies.test.ts; what is
// under test here is everything between the request and the row — the day key,
// the skip cap, ownership, and the `Date` scalar the day comes back as.

const CREATE = `mutation ($values: CreateHabitInput!) { createHabit(values: $values) { id name period targetCount } }`;
const MARK = `mutation ($id: ID!, $day: Date!, $status: String, $note: String) {
  markHabit(habitId: $id, day: $day, status: $status, note: $note) { id }
}`;
const CLEAR = `mutation ($id: ID!, $day: Date!) { clearHabit(habitId: $id, day: $day) { id } }`;
/** drizzle-graphql's own code for a value its `Date` scalar refuses. */
const INVALID_DAY = 'DRIZZLE_INVALID_INPUT_VALUE';
const ENTRIES = `query { habitEntries(orderBy: { day: { direction: asc, priority: 1 } }) { day status note } }`;

// Derived from the real clock rather than pinned: `markHabit` refuses a day
// that has not happened yet, which it can only judge against the day the server
// is actually having.
const today = new Date().toISOString().slice(0, 10);
const yesterday = addDays(today, -1);

let db: TestDb;
let mine: TestClient;
let theirs: TestClient;
let anonymous: TestClient;
let habitId: string;

const createHabit = async (client: TestClient, values: Record<string, unknown>): Promise<string> =>
  (await client.expectOk(CREATE, { values })).createHabit.id;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(() => closeTestDb(db));

beforeEach(async () => {
  await resetTestDb(db);
  mine = createClient(db, await createUser(db, 'mine@example.com'));
  theirs = createClient(db, await createUser(db, 'theirs@example.com'));
  anonymous = createClient(db, null);
  habitId = await createHabit(mine, { name: 'Read' });
});

describe('markHabit', () => {
  it('records the day it was sent, and hands it back as the same day', async () => {
    await mine.expectOk(MARK, { id: habitId, day: yesterday });
    const data = await mine.expectOk(ENTRIES);
    // The `Date` scalar serializes to `YYYY-MM-DD`, not to an instant: a habit
    // kept at 11pm on Tuesday is a Tuesday wherever it is read from.
    expect(data.habitEntries).toEqual([{ day: yesterday, status: 'done', note: null }]);
  });

  it('refuses a note over the maximum length, and records nothing', async () => {
    const note = 'n'.repeat(HABIT_DEFAULTS.maxNoteLength + 1);
    const error = await mine.expectError(MARK, { id: habitId, day: yesterday, note });
    expect(error.code).toBe(ErrorCode.BadUserInput);
    expect(await db.select().from(dbSchema.habitEntries)).toHaveLength(0);
  });

  it('records a smaller version as a kept day, counted whole', async () => {
    const data = await mine.expectOk(
      `mutation ($id: ID!, $day: Date!, $today: Date!) {
        markHabit(habitId: $id, day: $day, partial: true, note: "One page") {
          current(today: $today) { done met }
          entries { status partial note }
        }
      }`,
      { id: habitId, day: today, today },
    );
    expect(data.markHabit.current).toEqual({ done: 1, met: true });
    expect(data.markHabit.entries).toEqual([{ status: 'done', partial: true, note: 'One page' }]);
  });

  it('forgets the smaller version when the day is marked again without it', async () => {
    await mine.expectOk(
      `mutation ($id: ID!, $day: Date!) { markHabit(habitId: $id, day: $day, partial: true) { id } }`,
      {
        id: habitId,
        day: today,
      },
    );
    await mine.expectOk(MARK, { id: habitId, day: today });
    const data = await mine.expectOk('{ habitEntries { partial } }');
    expect(data.habitEntries).toEqual([{ partial: false }]);
  });

  it('refuses a skip that claims to be a smaller version, and records nothing', async () => {
    const error = await mine.expectError(
      `mutation ($id: ID!, $day: Date!) { markHabit(habitId: $id, day: $day, status: "skipped", partial: true) { id } }`,
      { id: habitId, day: today },
    );
    expect(error.code).toBe(ErrorCode.BadUserInput);
    expect((await mine.expectOk(ENTRIES)).habitEntries).toEqual([]);
  });

  it('stores the day verbatim, with no zone left to shift it', async () => {
    await mine.expectOk(MARK, { id: habitId, day: yesterday });
    const [row] = await db.select().from(dbSchema.habitEntries);
    expect(row.day).toBe(yesterday);
  });

  it('treats the day as the key: marking it twice is marking it once', async () => {
    await mine.expectOk(MARK, { id: habitId, day: today });
    await mine.expectOk(MARK, { id: habitId, day: today });
    expect(await db.select().from(dbSchema.habitEntries)).toHaveLength(1);
  });

  it('rewrites the day rather than adding to it when it changes', async () => {
    await mine.expectOk(MARK, { id: habitId, day: today, note: 'first' });
    await mine.expectOk(MARK, { id: habitId, day: today, status: 'skipped', note: 'second' });
    const data = await mine.expectOk(ENTRIES);
    expect(data.habitEntries).toEqual([{ day: today, status: 'skipped', note: 'second' }]);
  });

  it('answers with the tally the write just made, not the one before it', async () => {
    // The habit is returned from the same request that wrote the entry, and its
    // tally is read through a loader that answered once already.
    const data = await mine.expectOk(
      `mutation ($id: ID!, $day: Date!, $today: Date!) {
        markHabit(habitId: $id, day: $day) { current(today: $today) { done met } }
      }`,
      { id: habitId, day: today, today },
    );
    expect(data.markHabit).toEqual({ current: { done: 1, met: true } });
  });

  it('refuses a day that is not one', async () => {
    const error = await mine.expectError(MARK, { id: habitId, day: 'yesterday' });
    expect(error.code).toBe(INVALID_DAY);
  });

  it('refuses a status that is neither done nor skipped', async () => {
    const error = await mine.expectError(MARK, { id: habitId, day: today, status: 'maybe' });
    expect(error.code).toBe(ErrorCode.BadUserInput);
    expect(error.message).toContain('"done" or "skipped"');
  });

  it('allows tomorrow, because somewhere it is already today', async () => {
    await expect(mine.expectOk(MARK, { id: habitId, day: addDays(today, 1) })).resolves.toBeTruthy();
  });

  it('refuses a day no zone on earth has reached', async () => {
    const error = await mine.expectError(MARK, { id: habitId, day: addDays(today, 2) });
    expect(error.code).toBe(ErrorCode.BadUserInput);
    expect(error.message).toBe('That day has not happened yet.');
  });

  it('refuses to record a day against an archived habit', async () => {
    await mine.expectOk(
      `mutation ($id: UUID!) { updateHabit(set: { archivedAt: "2026-01-01T00:00:00Z" }, where: { id: { eq: $id } }) { id } }`,
      { id: habitId },
    );
    const error = await mine.expectError(MARK, { id: habitId, day: today });
    // An archived habit is a record, not a practice — the archive is not a place
    // where history keeps changing.
    expect(error.code).toBe(ErrorCode.BadUserInput);
    expect(error.message).toContain('archived');
  });

  it('refuses another user’s habit as NOT_FOUND', async () => {
    const error = await mine.expectError(MARK, { id: await createHabit(theirs, { name: 'Theirs' }), day: today });
    expect(error.code).toBe(ErrorCode.NotFound);
    expect(await db.select().from(dbSchema.habitEntries)).toHaveLength(0);
  });

  it('refuses a request with no session at all', async () => {
    const error = await anonymous.expectError(MARK, { id: habitId, day: today });
    expect(error.code).toBe(ErrorCode.Unauthenticated);
  });
});

describe('an amount on a day', () => {
  const MARK_AMOUNT = `mutation ($id: ID!, $day: Date!, $status: String, $amount: Int, $partial: Boolean, $note: String) {
    markHabit(habitId: $id, day: $day, status: $status, amount: $amount, partial: $partial, note: $note) { id }
  }`;
  const DAY = `{ habitEntries(orderBy: { day: { direction: asc, priority: 1 } }) { status amount dailyAmount partial note } }`;
  let water: string;

  beforeEach(async () => {
    water = await createHabit(mine, { name: 'Water', dailyAmount: 8 });
  });

  const entriesNow = async () => (await mine.expectOk(DAY)).habitEntries;

  it('records a day short of its amount as a smaller version, still counted whole', async () => {
    const data = await mine.expectOk(
      `mutation ($id: ID!, $day: Date!, $today: Date!) {
        markHabit(habitId: $id, day: $day, amount: 5) { current(today: $today) { done met } }
      }`,
      { id: water, day: today, today },
    );
    expect(data.markHabit.current).toEqual({ done: 1, met: true });
    expect(await entriesNow()).toEqual([{ status: 'done', amount: 5, dailyAmount: 8, partial: true, note: null }]);
  });

  it('records the whole amount when it is sent, and when it is left out', async () => {
    await mine.expectOk(MARK_AMOUNT, { id: water, day: yesterday, amount: 8 });
    await mine.expectOk(MARK_AMOUNT, { id: water, day: today });
    expect(await entriesNow()).toEqual([
      { status: 'done', amount: 8, dailyAmount: 8, partial: false, note: null },
      { status: 'done', amount: 8, dailyAmount: 8, partial: false, note: null },
    ]);
  });

  it('stores an amount past the goal as it was sent, and as a whole day', async () => {
    await mine.expectOk(MARK_AMOUNT, { id: water, day: today, amount: 10 });
    expect(await entriesNow()).toEqual([{ status: 'done', amount: 10, dailyAmount: 8, partial: false, note: null }]);
  });

  it('treats the amount as a total: the same mark twice is one row with one amount', async () => {
    await mine.expectOk(MARK_AMOUNT, { id: water, day: today, amount: 3 });
    await mine.expectOk(MARK_AMOUNT, { id: water, day: today, amount: 3 });
    expect(await entriesNow()).toEqual([{ status: 'done', amount: 3, dailyAmount: 8, partial: true, note: null }]);
  });

  it('keeps a declared smaller version partial even at the whole amount', async () => {
    await mine.expectOk(MARK_AMOUNT, { id: water, day: today, amount: 8, partial: true, note: 'Tap water' });
    expect(await entriesNow()).toEqual([
      { status: 'done', amount: 8, dailyAmount: 8, partial: true, note: 'Tap water' },
    ]);
  });

  it('refuses an amount of nothing, one past the cap, and one on a skip, recording nothing', async () => {
    for (const variables of [
      { amount: 0 },
      { amount: -1 },
      { amount: HABIT_DEFAULTS.maxAmount + 1 },
      { amount: 3, status: 'skipped' },
    ]) {
      const error = await mine.expectError(MARK_AMOUNT, { id: water, day: today, ...variables });
      expect(error.code).toBe(ErrorCode.BadUserInput);
    }
    expect(await db.select().from(dbSchema.habitEntries)).toHaveLength(0);
  });

  it('stores a skip with the neutral amount', async () => {
    await mine.expectOk(MARK_AMOUNT, { id: water, day: today, status: 'skipped' });
    expect(await entriesNow()).toEqual([{ status: 'skipped', amount: 1, dailyAmount: 1, partial: false, note: null }]);
  });

  it('keeps what a day measured against after the habit asks for more', async () => {
    await mine.expectOk(MARK_AMOUNT, { id: water, day: yesterday, amount: 5 });
    await mine.expectOk(MARK_AMOUNT, { id: water, day: today, amount: 8 });
    await mine.expectOk(
      `mutation ($id: UUID!) { updateHabit(set: { dailyAmount: 10 }, where: { id: { eq: $id } }) { id } }`,
      { id: water },
    );
    // "5 of 8" and "8 of 8" were true the days they were written; asking for 10 later rewrites neither.
    expect(await entriesNow()).toEqual([
      { status: 'done', amount: 5, dailyAmount: 8, partial: true, note: null },
      { status: 'done', amount: 8, dailyAmount: 8, partial: false, note: null },
    ]);
  });

  it('refuses a short kept day that is not a smaller version, whoever writes it', async () => {
    const [habit] = await db.select().from(dbSchema.habits).where(eq(dbSchema.habits.id, water));
    const short = { userId: habit.userId, habitId: water, amount: 5, dailyAmount: 8 };
    const error = await db
      .insert(dbSchema.habitEntries)
      .values({ ...short, day: today, partial: false })
      .then(
        () => null,
        (failure: Error) => failure,
      );
    expect(String(error?.cause ?? error)).toContain('ck_habit_entries_short_is_partial');
    // The same row owned up to as a smaller version is fine.
    await db.insert(dbSchema.habitEntries).values({ ...short, day: yesterday, partial: true });
  });
});

describe('the skip cap', () => {
  // A whole month in the past, so every day in it is a day that has happened
  // and the period holds enough of them to reach the cap.
  const lastMonth = periodBefore('month', today).start;
  let monthly: string;

  beforeEach(async () => {
    monthly = await createHabit(mine, { name: 'Run', period: 'month', targetCount: 10 });
  });

  const skip = (day: string) => mine.run(MARK, { id: monthly, day, status: 'skipped' });

  it('allows a period to be skipped up to the cap', async () => {
    await mine.expectOk(MARK, { id: monthly, day: lastMonth, status: 'skipped' });
    await mine.expectOk(MARK, { id: monthly, day: addDays(lastMonth, 1), status: 'skipped' });
    expect(await db.select().from(dbSchema.habitEntries)).toHaveLength(2);
  });

  it('refuses the one past it, and says what the limit is', async () => {
    await skip(lastMonth);
    await skip(addDays(lastMonth, 1));
    const error = await mine.expectError(MARK, { id: monthly, day: addDays(lastMonth, 2), status: 'skipped' });
    expect(error.code).toBe(ErrorCode.BadUserInput);
    expect(error.message).toContain('The limit is 2.');
  });

  it('lets a period at the cap change its mind about which days it declined', async () => {
    // Counted over the period's other days rather than incremented: rewriting a
    // day that is already a skip is not a new one.
    await skip(lastMonth);
    await skip(addDays(lastMonth, 1));
    await expect(
      mine.expectOk(MARK, { id: monthly, day: lastMonth, status: 'skipped', note: 'ill' }),
    ).resolves.toBeTruthy();
  });

  it('does not count a day kept against the cap', async () => {
    await skip(lastMonth);
    await skip(addDays(lastMonth, 1));
    await expect(mine.expectOk(MARK, { id: monthly, day: addDays(lastMonth, 2) })).resolves.toBeTruthy();
  });

  it('counts the cap per period, not per habit', async () => {
    const twoMonthsBack = periodBefore('month', lastMonth).start;
    await skip(lastMonth);
    await skip(addDays(lastMonth, 1));
    await expect(mine.expectOk(MARK, { id: monthly, day: twoMonthsBack, status: 'skipped' })).resolves.toBeTruthy();
  });
});

describe('clearHabit', () => {
  beforeEach(async () => {
    await mine.expectOk(MARK, { id: habitId, day: yesterday });
    await mine.expectOk(MARK, { id: habitId, day: today });
  });

  it('leaves the day untouched rather than missed', async () => {
    await mine.expectOk(CLEAR, { id: habitId, day: today });
    const data = await mine.expectOk(ENTRIES);
    expect(data.habitEntries).toEqual([{ day: yesterday, status: 'done', note: null }]);
  });

  it('is a no-op on a day that was never recorded', async () => {
    await expect(mine.expectOk(CLEAR, { id: habitId, day: addDays(today, -30) })).resolves.toBeTruthy();
    expect(await db.select().from(dbSchema.habitEntries)).toHaveLength(2);
  });

  it('refuses a day that is not one', async () => {
    expect((await mine.expectError(CLEAR, { id: habitId, day: '2026-02-31' })).code).toBe(INVALID_DAY);
  });

  it('refuses another user’s habit as NOT_FOUND', async () => {
    const error = await theirs.expectError(CLEAR, { id: habitId, day: today });
    expect(error.code).toBe(ErrorCode.NotFound);
    expect(await db.select().from(dbSchema.habitEntries)).toHaveLength(2);
  });

  it('answers with the tally the clear just left', async () => {
    const data = await mine.expectOk(
      `mutation ($id: ID!, $day: Date!, $today: Date!) {
        clearHabit(habitId: $id, day: $day) { current(today: $today) { done met } }
      }`,
      { id: habitId, day: today, today },
    );
    // Yesterday is still kept, but today is its own period and back to untouched.
    expect(data.clearHabit.current).toEqual({ done: 0, met: false });
  });
});

describe('the fields the grid reads', () => {
  const HISTORY = `query ($id: UUID!, $today: Date!, $periods: Int!) {
    habit(where: { id: { eq: $id } }) { history(periods: $periods, today: $today) { start end } }
  }`;

  beforeEach(async () => {
    await mine.expectOk(MARK, { id: habitId, day: today });
  });

  it('returns the periods asked for, oldest first', async () => {
    const data = await mine.expectOk(HISTORY, { id: habitId, today, periods: 3 });
    const [first, second, third] = data.habit.history;
    expect(first.end).toBe(second.start);
    expect(second.end).toBe(third.start);
    expect(third.start).toBe(today);
  });

  it('clamps an absurd window rather than answering with an error', async () => {
    // A grid asking for a thousand periods is a client bug, and 52 of them is
    // more useful than a failed screen.
    const data = await mine.expectOk(HISTORY, { id: habitId, today, periods: 1000 });
    expect(data.habit.history).toHaveLength(52);
    expect((await mine.expectOk(HISTORY, { id: habitId, today, periods: 0 })).habit.history).toHaveLength(1);
  });

  it('refuses a `today` that is not a day', async () => {
    const error = await mine.expectError(HISTORY, { id: habitId, today: 'now', periods: 3 });
    expect(error.code).toBe(INVALID_DAY);
  });

  it('falls back to the server’s own day when the client does not send one', async () => {
    // Only ever a fallback — the client sends its own — but it must not throw.
    const data = await mine.expectOk(
      `query ($id: UUID!) { habit(where: { id: { eq: $id } }) { current { start met } history { start } } }`,
      { id: habitId },
    );
    expect(data.habit.current.start).toBe(today);
    expect(data.habit.history).toHaveLength(12);
  });

  it('counts the current period over the caller’s own entries only', async () => {
    const data = await mine.expectOk(
      `query ($id: UUID!, $today: Date!) {
        habit(where: { id: { eq: $id } }) {
          current(today: $today) { start end done skipped target effectiveTarget met }
        }
      }`,
      { id: habitId, today },
    );
    expect(data.habit).toEqual({
      current: {
        start: today,
        end: addDays(today, 1),
        done: 1,
        skipped: 0,
        target: 1,
        effectiveTarget: 1,
        met: true,
      },
    });
  });

  it('hides another user’s entries from the relation as well as the list', async () => {
    const data = await theirs.expectOk(`query { habits { id entries { day } } habitEntries { day } }`);
    expect(data).toEqual({ habits: [], habitEntries: [] });
  });

  it('hands a mark back inside the span of days the caller asked for, and not outside it', async () => {
    // What the overview sends: one week or month of a habit, its end exclusive.
    const MARK_IN_SPAN = `mutation ($id: ID!, $day: Date!, $from: Date!, $to: Date!) {
      markHabit(habitId: $id, day: $day) {
        rangeEntries: entries(where: { day: { gte: $from, lt: $to } }, limit: 31) { day }
      }
    }`;
    const span = { from: addDays(today, -2), to: today };
    // Today is already marked, and is the span's exclusive end.
    await mine.expectOk(MARK, { id: habitId, day: addDays(today, -3) });
    const data = await mine.expectOk(MARK_IN_SPAN, { id: habitId, day: yesterday, ...span });
    expect(data.markHabit.rangeEntries).toEqual([{ day: yesterday }]);
  });
});
