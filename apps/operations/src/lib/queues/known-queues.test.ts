import { describe, expect, it } from 'vitest';

import { knownQueueLabel, rememberQueues } from './known-queues';

describe('the names of the queues this tab has read (G-OPSW-015-3)', () => {
  it('knows a queue once it was read, in this app’s words', () => {
    expect(knownQueueLabel('q-1')).toBeUndefined();
    rememberQueues([{ id: 'q-1', queue_key: 'SAFETY' }]);
    expect(knownQueueLabel('q-1')).toBe('Safety');
  });

  it('says nothing of a key this app has no words for, and echoes neither the key nor the address', () => {
    rememberQueues([
      { id: 'q-2', queue_key: 'SOMETHING_NEW' },
      { id: 'q-3', queue_key: 'constructor' },
    ]);
    expect(knownQueueLabel('q-2')).toBeUndefined();
    expect(knownQueueLabel('q-3')).toBeUndefined();
    expect(knownQueueLabel('constructor')).toBeUndefined();
  });

  it('a broken answer does not stop it', () => {
    rememberQueues([null, undefined, { id: 'q-4', queue_key: 'DISPATCH' }]);
    expect(knownQueueLabel('q-4')).toBe('Dispatch');
  });
});
