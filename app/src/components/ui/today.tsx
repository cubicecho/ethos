import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { todayClock } from "@/components/ui/today-base";
import { type Day, today } from "@/lib/day";

const subscribe = todayClock((check) => {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      check();
    }
  });
  return () => subscription.remove();
});

/**
 * The day it is, `YYYY-MM-DD`, in the reader's zone or in `timeZone`, moving on at midnight and
 * when the app comes back to the front after the day has changed. A component re-renders only
 * when the day does.
 *
 * @param timeZone - An IANA zone, `Europe/Berlin`: a user's own zone kept on the server. Left out,
 * the reader's own.
 */
export function useToday(timeZone?: string): Day {
  const read = () => today(timeZone);
  return useSyncExternalStore(subscribe, read, read);
}
