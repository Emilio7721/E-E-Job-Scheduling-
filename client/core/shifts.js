import { state } from './state.js';
import { api } from './util.js';

export async function loadShifts() {
  const from = new Date(state.weekStart);
  const to = new Date(state.weekStart); to.setDate(to.getDate() + 7);
  // Members only ever see their own jobs; admins choose.
  const mine = state.me?.role !== 'admin' || state.scheduleFilter === 'mine';
  const { shifts } = await api(`/api/shifts?from=${from.toISOString()}&to=${to.toISOString()}${mine ? '&mine=1' : ''}`);
  state.shifts = shifts;
}
