// Bayan — when to prompt, and which chapter to pick. Pure functions (no chrome APIs).
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});
  const DAY_MS = 24 * 60 * 60 * 1000;

  function parseClock(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
    if (!match) return null;
    const minutes = Number(match[1]) * 60 + Number(match[2]);
    return minutes >= 0 && minutes <= 24 * 60 ? minutes : null;
  }

  function minutesOfDay(date) {
    return date.getHours() * 60 + date.getMinutes();
  }

  /** True when `date` (local time) falls inside [start, end). Supports windows crossing midnight. */
  function inWindow(date, start, end) {
    const s = parseClock(start);
    const e = parseClock(end);
    if (s === null || e === null || s === e) return true;
    const m = minutesOfDay(date);
    return s < e ? m >= s && m < e : m >= s || m < e;
  }

  /** Next local time at or after `date` when the window opens. */
  function nextWindowStart(date, start) {
    const s = parseClock(start) ?? 0;
    const candidate = new Date(date);
    candidate.setHours(Math.floor(s / 60), s % 60, 0, 0);
    if (candidate.getTime() <= date.getTime()) candidate.setDate(candidate.getDate() + 1);
    return candidate;
  }

  /**
   * Picks the next prompt time: now + uniform(min, max) minutes; if that lands outside the
   * daily window, move to the next window opening plus a little jitter.
   */
  function nextTriggerTime(settings, now = Date.now(), random = Math.random) {
    const min = Math.max(1, Number(settings.minMinutes) || 45);
    const max = Math.max(min, Number(settings.maxMinutes) || min);
    const target = new Date(now + (min + random() * (max - min)) * 60000);
    if (inWindow(target, settings.windowStart, settings.windowEnd)) return target.getTime();
    const opening = nextWindowStart(target, settings.windowStart);
    return opening.getTime() + Math.round(random() * Math.min(15, max) * 60000);
  }

  /**
   * Selection weight for a chapter. Chapters with a low mistake rate come up less often;
   * unseen or long-unseen chapters come up more often.
   *   errorRate  = (mistakes + revealed + 1) / (wordsReached + 10)   (Laplace-smoothed)
   *   recency    = 1 + min(days since last seen, 14) / 7            (1x .. 3x)
   *   weight     = (0.05 + errorRate) * recency
   */
  function chapterWeight(stat, now = Date.now()) {
    const s = stat || {};
    const errorRate = ((s.mistakes || 0) + (s.revealed || 0) + 1) / ((s.wordsReached || 0) + 10);
    const days = s.lastSeen ? (now - s.lastSeen) / DAY_MS : 14;
    const recency = 1 + Math.min(Math.max(days, 0), 14) / 7;
    return (0.05 + errorRate) * recency;
  }

  function pickChapter(chapters, stats = {}, { lastChapter = null, now = Date.now(), random = Math.random } = {}) {
    if (!chapters.length) return null;
    const weights = chapters.map((c) => chapterWeight(stats[c], now) * (c === lastChapter && chapters.length > 1 ? 0.15 : 1));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = random() * total;
    for (let i = 0; i < chapters.length; i += 1) {
      r -= weights[i];
      if (r < 0) return chapters[i];
    }
    return chapters[chapters.length - 1];
  }

  /** Folds a finished session into the per-chapter stats record. */
  function applySession(stat, session, now = Date.now()) {
    const s = { attempts: 0, completed: 0, wordsReached: 0, mistakes: 0, revealed: 0, lastSeen: 0, history: [], ...stat };
    s.attempts += 1;
    s.completed += session.completed ? 1 : 0;
    s.wordsReached += session.wordsReached || 0;
    s.mistakes += session.mistakes || 0;
    s.revealed += session.revealed || 0;
    s.lastSeen = now;
    s.history = [
      ...s.history,
      {
        at: now,
        wordsReached: session.wordsReached || 0,
        totalWords: session.totalWords || 0,
        mistakes: session.mistakes || 0,
        revealed: session.revealed || 0,
        completed: Boolean(session.completed),
        mode: session.mode === 'write' ? 'write' : 'recite'
      }
    ].slice(-20);
    return s;
  }

  Bayan.Scheduler = { parseClock, inWindow, nextWindowStart, nextTriggerTime, chapterWeight, pickChapter, applySession };
  if (typeof module !== 'undefined' && module.exports) module.exports = Bayan.Scheduler;
})(typeof globalThis !== 'undefined' ? globalThis : self);
