import { useSyncExternalStore } from 'react';
import { getBindings, subscribeBindings } from './keyboard-bindings';

const skipSubscription = () => () => {};

export function useKeyboardBindings(subscribe = true) {
  return useSyncExternalStore(subscribe ? subscribeBindings : skipSubscription, getBindings, getBindings);
}
