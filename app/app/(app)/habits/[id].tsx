import { useQuery } from '@apollo/client';
import { useLocalSearchParams } from 'expo-router';
import { BackToTodayLink } from '@/components/domain/habit/back-to-today-link';
import { HabitGrid } from '@/components/domain/habit/habit-grid';
import { HabitPage } from '@/components/domain/habit/habit-page';
import { SmallerVersions } from '@/components/domain/habit/smaller-versions';
import { useMarkHabitDay } from '@/components/domain/habit/use-mark-habit';
import { LoadState } from '@/components/domain/query/load-state';
import { EmptyState } from '@/components/empty-state';
import { PageLayout } from '@/components/page-layout';
import { Section } from '@/components/section';
import { Alert } from '@/components/ui/alert';
import { Search } from '@/components/ui/icons';
import { useToday } from '@/components/ui/today';
import { HabitDocument } from '@/lib/graphql';

/** One habit: its numbers, and its grid of days to mark. */
export default function HabitScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const today = useToday();
  const habitQuery = useQuery(HabitDocument, {
    variables: { id, today },
    skip: !id,
  });
  const { setDay, isPending, error: markError } = useMarkHabitDay(today);

  const habit = habitQuery.data?.habit;
  if (!habit) {
    return (
      <PageLayout
        width="prose"
        title="Habit"
        contentSlot={
          // The failure goes ahead of not-found: with the API unreachable, telling
          // someone their habit is gone when it is not is worse than telling nothing.
          <LoadState
            query={habitQuery}
            what="this habit"
            count={0}
            emptySlot={
              <EmptyState
                iconSlot={<Search />}
                title="That habit doesn't exist, or isn't yours."
                actionSlot={<BackToTodayLink />}
              />
            }
          />
        }
      />
    );
  }

  return (
    <HabitPage
      habit={habit}
      today={today}
      contentSlot={
        <>
          <Section
            title="History"
            description="Press a day: kept, skipped, then neither."
            contentSlot={
              <>
                <HabitGrid
                  habit={habit}
                  history={habit.history}
                  entries={habit.entries}
                  today={today}
                  disabled={isPending}
                  onValueChange={(day, value) => setDay(habit.id, day, value)}
                />
                {markError ? <Alert variant="destructive" className="mt-3" description={markError} /> : null}
              </>
            }
          />
          {/* Drawn only once there is one: most habits never have a smaller version. */}
          {habit.entries.some((entry) => entry.partial) ? (
            <Section
              title="Smaller versions"
              description="Days you kept it, but not all of it. They count the same."
              contentSlot={<SmallerVersions entries={habit.entries} />}
            />
          ) : null}
        </>
      }
    />
  );
}
