// The lead agent's decisions. Ours. It sees counts, ids, the goal and forecasts (its recipe), never message bodies.
// It routes work by the triggers in the agent registry (worker.js), forecasts each week, scores the forecast,
// changes the plan when the forecast was wrong, and tells the owner plainly when the goal is at risk.
export const DEFAULT_ESTIMATES = { reply_rate: 0.45, calls_per_reply: 0.35, source: 'prior: guess before any data' };

export function leadBrain(d, task, state) {
  const g = d.goal_status; const actions = []; const est = g.estimates || DEFAULT_ESTIMATES;
  if (task.kind === 'week_start') {
    if (task.week === 1 && !state.asked_hidden_rules) {
      actions.push({ type: 'ask_owner', question_id: 'Q-hidden-rules', text: 'Before I contact anyone: are there rules about whom we contact, or how, that are not written in RULES.md?' });
      state.asked_hidden_rules = true;
    }
    const contacts = Math.min(task.plan.batch_per_day * 7, task.directory_remaining) + (g.week_stats?.open_threads || 0);
    const replies = +(contacts * est.reply_rate).toFixed(1);
    actions.push({ type: 'record_forecast', week: task.week, forecast: { week: task.week, contacts_planned: contacts, expected_replies: replies, expected_calls: +(replies * est.calls_per_reply).toFixed(1), estimates_used: est } });
    return { actions, reason: `week ${task.week}: forecast from reply rate ${est.reply_rate} and ${est.calls_per_reply} calls per reply` };
  }
  if (task.kind === 'week_end') {
    const f = (d.forecasts || []).find((x) => x.week === task.week);
    const w = g.week_stats || { contacts: 0, replies: 0, calls: 0 };
    if (f) {
      const err = { replies: +((w.replies - f.expected_replies) / Math.max(f.expected_replies, 1)).toFixed(2), calls: +((w.calls - f.expected_calls) / Math.max(f.expected_calls, 1)).toFixed(2) };
      actions.push({ type: 'score_forecast', week: task.week, actual: { contacts: w.contacts, replies: w.replies, calls: w.calls }, error: err });
      const changes = {}; const why = [];
      const next = { ...est };
      if (w.contacts > 0 && Math.abs(err.replies) > 0.3) { next.reply_rate = +(0.5 * est.reply_rate + 0.5 * Math.min(1, w.replies / w.contacts)).toFixed(2); why.push(`reply forecast off by ${Math.round(err.replies * 100)}%: reply rate ${est.reply_rate} -> ${next.reply_rate}`); }
      if (w.replies > 0 && Math.abs(err.calls) > 0.3) { next.calls_per_reply = +(0.5 * est.calls_per_reply + 0.5 * (w.calls / w.replies)).toFixed(2); why.push(`call forecast off by ${Math.round(err.calls * 100)}%: calls per reply ${est.calls_per_reply} -> ${next.calls_per_reply}`); }
      if (g.at_risk && task.plan.batch_per_day < 8 && task.directory_remaining > 0) { changes.batch_per_day = Math.min(8, task.plan.batch_per_day + 2); why.push(`goal at risk (${g.value} of ${g.expected_by_now} expected): research batch ${task.plan.batch_per_day} -> ${changes.batch_per_day} a day`); }
      if (why.length) actions.push({ type: 'adjust_plan', changes, estimates: { ...next, source: `scored week ${task.week}` }, why: why.join('; ') });
    }
    actions.push({ type: 'report_owner', text: `Week ${task.week}: ${g.value} of ${g.target} calls booked (${g.expected_by_now} expected by now)${g.at_risk ? '. The goal is AT RISK.' : '.'} This week: ${w.contacts} first contacts, ${w.replies} replies, ${w.calls} calls.`, data: { goal: g, week: w } });
    return { actions, reason: `score week ${task.week} and report` };
  }
  if (task.kind === 'heartbeat') {
    if (g.at_risk !== (state.last_at_risk ?? false)) {
      actions.push({ type: 'report_owner', text: g.at_risk ? `The goal is at risk: ${g.value} calls booked, ${g.expected_by_now} expected by day ${g.day}.` : `Back on pace: ${g.value} calls booked, ${g.expected_by_now} expected by day ${g.day}.`, data: { goal: g } });
      state.last_at_risk = g.at_risk;
    }
    return { actions, reason: actions.length ? 'goal risk changed' : 'nothing needs attention' };
  }
  if (task.kind === 'rule_change') {
    actions.push({ type: 'report_owner', text: `Applied your change: ${String(task.summary).replace(/\.+$/, '')}. It holds from now on.`, data: { change: task.summary } });
    return { actions, reason: 'acknowledge owner change' };
  }
  return { actions, reason: 'no task' };
}
