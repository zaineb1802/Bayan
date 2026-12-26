import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Arabic = require('../bayan/shared/arabic.js');
require('../bayan/shared/quran-text.js');
const RecitationTracker = require('../bayan/shared/tracker.js');
const { StreamCommitter } = require('../bayan/shared/stream-commit.js');
const Scheduler = require('../bayan/shared/scheduler.js');
const bundled = require('../bayan/data/quran-bundled.json');

const words = (text) => Arabic.tokenize(text);

test('normalisation strips tashkeel, tatweel and folds letter variants', () => {
  assert.equal(Arabic.normalizeWord('ٱلرَّحْمَٰنِ'), 'الرحمن');
  assert.equal(Arabic.normalizeWord('إِنَّآ'), 'انا');
  assert.equal(Arabic.normalizeWord('الصـــلاة'), 'الصلاه');
  assert.equal(Arabic.normalizeWord('فِی'), 'في');
  assert.equal(Arabic.normalizeWord('ۖ'), '');
});

test('word matching tolerates spelling variants but not real word swaps', () => {
  const n = Arabic.normalizeWord;
  assert.ok(Arabic.wordsMatch(n('العالمين'), n('ٱلْعَٰلَمِينَ')));
  assert.ok(Arabic.wordsMatch(n('ءامنوا'), n('آمنوا')));
  assert.ok(!Arabic.wordsMatch(n('تعلمون'), n('يعلمون'), 'strict'));
  assert.ok(!Arabic.wordsMatch(n('قال'), n('قل')));
  assert.ok(!Arabic.wordsMatch(n('الفلق'), n('الناس')));
});

test('bundled data strips the basmala from verse 1 and keeps Al-Fatihah intact', () => {
  assert.equal(bundled.chapters[112].ayahs[0].words[0].m[0], 'قل');
  assert.equal(bundled.chapters[1].ayahs[0].words.length, 4);
  assert.equal(Object.keys(bundled.chapters).length, 38);
});

function ikhlas(options) {
  return new RecitationTracker(bundled.chapters[112], options);
}

test('tracker: verse 1 is given, correct recitation completes the surah', () => {
  const t = ikhlas();
  assert.equal(Arabic.normalizeWord(t.current.text), 'الله');
  const { events, halted } = t.feed(words('الله الصمد لم يلد ولم يولد ولم يكن له كفوا احد'));
  assert.equal(halted, false);
  assert.equal(events.at(-1).type, 'complete');
  assert.deepEqual(t.summary(), { totalWords: 11, wordsReached: 11, correct: 11, mistakes: 0, revealed: 0, forgiven: 0, completed: true });
});

test('tracker: a wrong word halts the batch, 3 failures reveal the word', () => {
  const t = ikhlas();
  let r = t.feed(words('الله الواحد الصمد'));
  assert.equal(r.halted, true);
  assert.equal(r.consumed, 2);
  assert.deepEqual(r.events.map((e) => e.type), ['correct', 'mistake']);
  r = t.feed(words('الاحد'));
  assert.equal(r.events[0].failures, 2);
  r = t.feed(words('القيوم'));
  assert.deepEqual(r.events.map((e) => e.type), ['mistake', 'revealed']);
  assert.equal(t.current.text, 'لَمْ');
  assert.equal(t.summary().revealed, 1);
  assert.equal(t.summary().mistakes, 3);
});

test('tracker: repeating earlier words after a mistake is not a mistake', () => {
  const t = ikhlas();
  t.feed(words('الله الصمد لم يلد'));
  const r = t.feed(words('ولم يكن')); // skipped "يولد"
  assert.deepEqual(r.events.map((e) => e.type), ['correct', 'mistake']);
  const again = t.feed(words('الله الصمد لم يلد ولم يولد'));
  assert.equal(again.halted, false);
  assert.equal(Arabic.normalizeWord(t.current.text), 'ولم');
  assert.equal(Arabic.normalizeWord(t.units[t.pos - 1].text), 'يولد');
});

test('tracker: preamble and multi-part Uthmani words', () => {
  const t = new RecitationTracker(bundled.chapters[109]);
  // Verse 1 ("قل يا أيها الكافرون") is shown; recite it again plus verse 2 with basmala first.
  const r = t.feed(words('بسم الله الرحمن الرحيم قل يا ايها الكافرون لا اعبد ما تعبدون'));
  assert.equal(r.halted, false);
  assert.equal(t.summary().wordsReached, 4);

  const fromStart = new RecitationTracker(bundled.chapters[109], { givenVerses: 0 });
  const split = fromStart.feed(words('قل يا ايها الكافرون'));
  assert.equal(split.halted, false);
  assert.equal(fromStart.pos, 3);
  const glued = new RecitationTracker(bundled.chapters[109], { givenVerses: 0 });
  assert.equal(glued.feed(words('قل ياايها الكافرون')).halted, false);
  assert.equal(glued.pos, 3);
});

test('tracker: preamble words are only ignored before the recitation starts', () => {
  const t = ikhlas();
  assert.equal(t.feed(words('اعوذ بالله من الشيطان الرجيم')).halted, false);
  t.feed(words('الله الصمد'));
  const r = t.feed(words('من شر ما خلق'));
  assert.equal(r.halted, true);
  assert.equal(r.events[0].heard, 'من');
});

test('tracker: ASR merge/split of adjacent words and forgiven short particle', () => {
  const t = ikhlas();
  assert.equal(t.feed(words('اللهالصمد')).halted, false); // glued
  assert.equal(t.pos, t.startPos + 2);
  assert.equal(t.feed(words('لم ي لد')).halted, false); // split
  const kafirun = new RecitationTracker(bundled.chapters[109]);
  // Verse 2 is "لا أعبد ما تعبدون": ASR swallowed "لا".
  const r = kafirun.feed(words('اعبد ما تعبدون'));
  assert.equal(r.halted, false);
  assert.equal(kafirun.summary().forgiven, 1);
});

test('tracker: optimistic (no-penalty) feeding accepts matches and stops at the first misfit', () => {
  const t = ikhlas();
  const r = t.feed(words('الله الصمد خطأ لم'), { penalize: false });
  assert.equal(r.halted, false);
  assert.equal(r.consumed, 2);
  assert.deepEqual(r.outcomes, ['correct', 'correct']);
  assert.equal(t.summary().mistakes, 0);
  // The same words arriving again (now committed) are repeats, not mistakes.
  const again = t.feed(words('الله الصمد لم'));
  assert.deepEqual(again.outcomes, ['repeat', 'repeat', 'correct']);
});

test('tracker: preview reports tentative matches without moving', () => {
  const t = ikhlas();
  assert.equal(t.preview(words('الله الصمد خطأ')), 2);
  assert.equal(t.pos, t.startPos);
});

test('stream committer: LocalAgreement-2 commits stable prefix, final flushes', () => {
  const c = new StreamCommitter();
  let r = c.update(words('الله'), 1000, false, 0);
  assert.deepEqual(r.committed, []);
  r = c.update(words('الله الصمد'), 2000, false, 0);
  assert.deepEqual(r.committed.map((x) => x.word), ['الله']);
  assert.equal(r.committed[0].heardBy, 1000);
  assert.equal(r.committed[0].notBefore, 0);
  r = c.update(words('الله الصمد لم'), 3000, false, 0);
  assert.deepEqual(r.committed.map((x) => x.word), ['الصمد']);
  assert.deepEqual(r.tentative.map((x) => x.word), ['لم']);
  assert.equal(r.tentative[0].heardBy, 3000);
  // A revised earlier word does not get re-emitted.
  r = c.update(words('اللهو الصمد لم يلد'), 4000, true, 0);
  assert.deepEqual(r.committed.map((x) => x.word), ['لم', 'يلد']);
  assert.equal(r.committed[0].heardBy, 3000);
  assert.deepEqual(c.committed, []);
});

test('scheduler: window handling and next trigger', () => {
  const at = (h, m) => new Date(2026, 0, 10, h, m);
  assert.ok(Scheduler.inWindow(at(9, 0), '09:00', '22:00'));
  assert.ok(!Scheduler.inWindow(at(22, 0), '09:00', '22:00'));
  assert.ok(Scheduler.inWindow(at(23, 30), '21:00', '02:00'));
  const settings = { minMinutes: 45, maxMinutes: 120, windowStart: '09:00', windowEnd: '22:00' };
  const t1 = Scheduler.nextTriggerTime(settings, at(10, 0).getTime(), () => 0.5);
  assert.equal(new Date(t1).getHours() * 60 + new Date(t1).getMinutes(), 10 * 60 + 82);
  const late = Scheduler.nextTriggerTime(settings, at(21, 30).getTime(), () => 0);
  assert.equal(new Date(late).getDate(), 11);
  assert.equal(new Date(late).getHours(), 9);
});

test('scheduler: weights favour error-prone and unseen chapters', () => {
  const now = Date.now();
  const strong = { wordsReached: 400, mistakes: 1, revealed: 0, lastSeen: now };
  const weak = { wordsReached: 100, mistakes: 20, revealed: 5, lastSeen: now };
  assert.ok(Scheduler.chapterWeight(weak, now) > 3 * Scheduler.chapterWeight(strong, now));
  assert.ok(Scheduler.chapterWeight(undefined, now) > Scheduler.chapterWeight(strong, now));
  const counts = { 112: 0, 113: 0 };
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2000; i += 1) counts[Scheduler.pickChapter([112, 113], { 112: strong, 113: weak }, { now, random })] += 1;
  assert.ok(counts[113] > counts[112] * 3);
  const stat = Scheduler.applySession(undefined, { wordsReached: 10, totalWords: 11, mistakes: 2, revealed: 0, completed: false }, now);
  assert.equal(stat.attempts, 1);
  assert.equal(stat.history.length, 1);
});

// Typed exactly as on a standard Arabic keyboard (modern spelling, hamzas as usually typed,
// no diacritics), from verse 2 onward.
const TYPED = {
  1: 'الحمد لله رب العالمين الرحمن الرحيم مالك يوم الدين إياك نعبد وإياك نستعين اهدنا الصراط المستقيم صراط الذين أنعمت عليهم غير المغضوب عليهم ولا الضالين',
  93: 'والليل إذا سجى ما ودعك ربك وما قلى وللآخرة خير لك من الأولى ولسوف يعطيك ربك فترضى ألم يجدك يتيما فآوى ووجدك ضالا فهدى ووجدك عائلا فأغنى فأما اليتيم فلا تقهر وأما السائل فلا تنهر وأما بنعمة ربك فحدث',
  103: 'إن الإنسان لفي خسر إلا الذين آمنوا وعملوا الصالحات وتواصوا بالحق وتواصوا بالصبر',
  108: 'فصل لربك وانحر إن شانئك هو الأبتر',
  109: 'لا أعبد ما تعبدون ولا أنتم عابدون ما أعبد ولا أنا عابد ما عبدتم ولا أنتم عابدون ما أعبد لكم دينكم ولي دين',
  111: 'ما أغنى عنه ماله وما كسب سيصلى نارا ذات لهب وامرأته حمالة الحطب في جيدها حبل من مسد',
  114: 'ملك الناس إله الناس من شر الوسواس الخناس الذي يوسوس في صدور الناس من الجنة والناس'
};

function typeWords(tracker, text) {
  const mistakes = [];
  for (const raw of text.split(/\s+/)) {
    const { events } = tracker.feed([Arabic.normalizeWord(raw)]);
    for (const e of events) if (e.type === 'mistake') mistakes.push(raw);
  }
  return mistakes;
}

test('typing: standard-keyboard spelling matches the Uthmani text, even in strict mode', () => {
  for (const [number, text] of Object.entries(TYPED)) {
    const t = new RecitationTracker(bundled.chapters[number], { input: 'typing', strictness: 'strict' });
    assert.deepEqual(typeWords(t, text), [], `surah ${number}`);
    assert.ok(t.done, `surah ${number} completed`);
  }
});

test('typing: diacritics, tatweel and multi-part words typed joined or apart', () => {
  const apart = new RecitationTracker(bundled.chapters[82], { input: 'typing' });
  const ayah6 = 'يا أيها الإنسان ما غرك بربك الكريم';
  // Verse 1 is given; verses 2-5 lead up to the multi-part word in verse 6.
  const before = 'وإذا الكواكب انتثرت وإذا البحار فجرت وإذا القبور بعثرت علمت نفس ما قدمت وأخرت';
  assert.deepEqual(typeWords(apart, `${before} ${ayah6}`), []);
  const joined = new RecitationTracker(bundled.chapters[82], { input: 'typing' });
  assert.deepEqual(typeWords(joined, `${before} ياأيها الإنسان`), []);
  const vowelled = new RecitationTracker(bundled.chapters[112], { input: 'typing' });
  assert.deepEqual(typeWords(vowelled, 'اللَّهُ الصَّـــمَدُ'), []);
});

test('typing: skipped short words and retyped earlier words are mistakes', () => {
  const skip = new RecitationTracker(bundled.chapters[114], { input: 'typing' });
  assert.deepEqual(typeWords(skip, 'ملك الناس إله الناس شر'), ['شر']); // skipped "من"
  const spoken = new RecitationTracker(bundled.chapters[114]);
  assert.deepEqual(typeWords(spoken, 'ملك الناس إله الناس شر'), []); // speech forgives it
  const repeat = new RecitationTracker(bundled.chapters[112], { input: 'typing' });
  assert.deepEqual(typeWords(repeat, 'الله الله'), ['الله']);
});
