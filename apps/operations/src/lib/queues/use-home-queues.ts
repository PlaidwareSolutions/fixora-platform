'use client';

import { useCallback, useEffect, useState } from 'react';

import { type Answers, firstAnswer, nextAnswer, refusalIn, rereadIn } from './reread';
import {
  type OpsQueue,
  type QueueRead,
  type ReviewOverview,
  useQueueDeps,
  useQueues,
  useReviewCount,
} from './use-queue-data';

/** A read of the staff home and how old its answer is. */
export interface HomeRead<T> extends QueueRead<T> {
  /** When what is shown was read, by this computer's clock. */
  readonly readAt: string | undefined;
}
/** The queues of the staff home, read again by themselves while somebody can see them. */
export interface HomeQueues extends HomeRead<readonly OpsQueue[]> {
  readonly turn: number;
}

const isHidden = (): boolean =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden';

function useReadAt(): readonly [string | undefined, () => void] {
  const [readAt, setReadAt] = useState<string | undefined>(undefined);
  const onSuccess = useCallback(() => {
    setReadAt(new Date().toISOString());
  }, []);
  return [readAt, onSuccess];
}

/** The answers of a read as the home shows them, and the next read when `timed`. */
function useReread<T>(read: QueueRead<T>, timed: boolean): QueueRead<T> {
  const deps = useQueueDeps();
  const [held, setHeld] = useState<Answers<T>>(() => firstAnswer(read.state));
  const answers = nextAnswer(held, read.state);
  if (answers !== held) setHeld(answers);

  const [hidden, setHidden] = useState(isHidden);
  useEffect(() => {
    // coming back into view also reads at once: `useRead` does that for every screen
    const onChange = (): void => {
      setHidden(isHidden());
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      document.removeEventListener('visibilitychange', onChange);
    };
  }, []);

  const { refresh, busy, offline } = read;
  const wait = rereadIn({
    enabled: timed && deps !== undefined,
    busy,
    hidden,
    offline,
    failures: answers.failures,
    refusal: refusalIn(answers.of),
  });
  useEffect(() => {
    if (wait === undefined) return;
    // leaving the page or signing out unmounts the home, which ends the wait
    const timer = setTimeout(refresh, wait);
    return () => {
      clearTimeout(timer);
    };
  }, [wait, refresh]);

  return { ...read, state: answers.shown };
}

export function useHomeQueues(enabled: boolean): HomeQueues {
  const [readAt, onSuccess] = useReadAt();
  const queues = useQueues(enabled, undefined, { onSuccess, joinWhenSeen: true });
  return { ...useReread(queues, enabled), readAt, turn: queues.turn };
}

/**
 * The count of open AI reviews: read once with every read of the queues, or, for a person who sees no
 * queues, again by itself by the same rules.
 */
export function useHomeReviews(
  enabled: boolean,
  queues: HomeQueues | undefined,
): HomeRead<ReviewOverview> {
  const [readAt, onSuccess] = useReadAt();
  const reviews = useReviewCount(enabled, { onSuccess, follow: queues?.turn });
  return { ...useReread(reviews, enabled && queues === undefined), readAt };
}
