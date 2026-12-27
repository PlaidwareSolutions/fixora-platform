'use client';

import { useCallback, useEffect, useState } from 'react';

import { type Answers, firstAnswer, nextAnswer, refusalIn, rereadIn } from './reread';
import { type OpsQueue, type QueueRead, useQueueDeps, useQueues } from './use-queue-data';

/** The queues of the staff home, read again by themselves while somebody can see them. */
export interface HomeQueues extends QueueRead<readonly OpsQueue[]> {
  /** When the counts shown were read, by this computer's clock. */
  readonly readAt: string | undefined;
}

const isHidden = (): boolean =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden';

export function useHomeQueues(enabled: boolean): HomeQueues {
  const deps = useQueueDeps();
  const [readAt, setReadAt] = useState<string | undefined>(undefined);
  const onSuccess = useCallback(() => {
    setReadAt(new Date().toISOString());
  }, []);
  const queues = useQueues(enabled, undefined, { onSuccess, joinWhenSeen: true });
  const [held, setHeld] = useState<Answers<readonly OpsQueue[]>>(() => firstAnswer(queues.state));
  const answers = nextAnswer(held, queues.state);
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

  const { refresh, busy, offline } = queues;
  const wait = rereadIn({
    enabled: enabled && deps !== undefined,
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

  return { ...queues, state: answers.shown, readAt };
}
