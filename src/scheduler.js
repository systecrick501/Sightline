function zonedParts(date, timeZone) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const bag = {};
  for (const part of format.formatToParts(date)) bag[part.type] = part.value;
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    day: `${bag.year}-${bag.month}-${bag.day}`,
    minutes: hour * 60 + Number(bag.minute),
  };
}

export function shouldRunDaily({ now, hour, minute, lastRunAt, timeZone }) {
  const current = zonedParts(now, timeZone);
  const target = Number(hour) * 60 + Number(minute);
  if (!Number.isFinite(target) || current.minutes < target) return false;
  if (!lastRunAt) return true;
  const previous = zonedParts(new Date(lastRunAt), timeZone);
  return previous.day !== current.day;
}

export async function tickSchedule({
  now,
  hour,
  minute,
  lastScheduledAt,
  timeZone,
  run,
}) {
  if (!shouldRunDaily({ now, hour, minute, lastRunAt: lastScheduledAt, timeZone })) {
    return { ran: false };
  }
  const result = await run({ trigger: "schedule" });
  return { ran: true, result };
}
