// Unit tests for automod.js. Run with `npm.cmd test`.
//
// The hand-written cases use harmless stand-in words ("chicken", "cat", ...) so this
// file never has to spell out a slur. The real default list is tested generically:
// every entry is disguised programmatically and must still be caught, and a corpus
// of ordinary sentences must pass untouched.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileList, scan, termKey, allowKey, DEFAULT_THRESHOLDS } from './automod.js';

const list = compileList({
  terms: [
    { term: 'chicken', category: 'test' },
    { term: 'cat', category: 'test' },
    { term: 'boot', category: 'test' },
    { term: 'spam', category: 'test' },
    { term: 'gizmo', category: 'test', action: 'review' },
    { term: 'kill time', category: 'test' },
    { term: '1234', category: 'test' },
  ],
  allowlist: ['spammer', 'homo sapiens'],
});

const outcome = (text, l = list, thresholds) => scan(text, l, thresholds).outcome;

describe('disguised blacklisted words are rejected', () => {
  const disguises = [
    'chicken',
    'CHICKEN',
    'Martin is a chicken.',
    'ch1ck3n',
    'chiiiiicken',
    'C H i c k e n',
    'c.h.i.c.k.e.n',
    'c-h-i-c-k-e-n',
    'c_h_i_c_k_e_n',
    'ch i ck en',
    'сhicken', // Cyrillic es
    'chi​cken', // zero-width space
    'çhíckén',
    'ｃｈｉｃｋｅｎ', // full-width
    'chickens',
    'Cihcken', // swapped neighbours
    'ch!cken',
    'he is a ch!cken!',
  ];
  for (const text of disguises) {
    test(JSON.stringify(text), () => assert.equal(outcome(text), 'reject'));
  }
});

describe('worked examples from automod-plan.md', () => {
  test('Cihcken scores ~0.92 (reject)', () => {
    const r = scan('Cihcken', list);
    assert.equal(r.outcome, 'reject');
    assert.ok(Math.abs(r.score - 0.917) < 0.01, `score ${r.score}`);
  });
  test('Chickan goes to review', () => assert.equal(outcome('Chickan'), 'review'));
  test('Chikn goes to review', () => assert.equal(outcome('Chikn'), 'review'));
  test('Kitchen is accepted', () => assert.equal(outcome('Kitchen'), 'accept'));
  test('a word hidden inside another rejects', () => assert.equal(outcome('xxchickenxx'), 'reject'));
  test('a long word split in two goes to review', () => assert.equal(outcome('what a chick en'), 'review'));
});

describe('strict (short) terms', () => {
  test('exact, plural and spaced forms reject', () => {
    for (const text of ['cat', 'CATS', 'c a t', 'c4t']) assert.equal(outcome(text), 'reject', text);
  });
  test('no misspelling or inside-a-word matches', () => {
    for (const text of ['concatenate', 'cart', 'cot', 'scatter', 'a cot and a cart']) assert.equal(outcome(text), 'accept', text);
  });
  test('a double letter in the term must be there in the text', () => {
    assert.equal(outcome('a bot'), 'accept');
    assert.equal(outcome('booooot'), 'reject');
  });
});

describe('review-only terms', () => {
  test('never reject, even with an exact match and a low reject threshold', () => {
    const r = scan('gizmo', list, { reject: 0.5, review: 0.4 });
    assert.equal(r.outcome, 'review');
    assert.equal(r.score, 1);
  });
  test('do not hide a reject term in the same text', () => {
    assert.equal(outcome('gizmo chicken'), 'reject');
  });
});

describe('allowlist', () => {
  test('allowlisted words (and their plurals) are ignored', () => {
    assert.equal(outcome('he is a spammer'), 'accept');
    assert.equal(outcome('two spammers'), 'accept');
  });
  test('the word itself is still caught', () => assert.equal(outcome('spam'), 'reject'));
  test('a disguised spelling is not allowlisted', () => assert.equal(outcome('sp4mmer'), 'reject'));
  test('multi-word entries work', () => assert.equal(allowKey('Homo  Sapiens'), 'homo sapiens'));
  // Security review #4: a symbol standing in for a letter must not end the allowed word.
  test('an allowed prefix cannot hide a blacklisted word written with symbols', () => {
    const l = compileList({ terms: [{ term: 'chicken' }], allowlist: ['chick'] });
    for (const text of ['chick€n', 'chick@n', 'chick3n', 'the chick€ns']) {
      assert.notEqual(outcome(text, l), 'accept', text);
    }
    assert.equal(outcome('a chick! wow', l), 'accept', 'trailing punctuation still works');
  });
  test('allowing a word does not allow a blacklisted longer form of it', () => {
    const l = compileList({ terms: [{ term: 'grapes' }], allowlist: ['grape'] });
    assert.equal(outcome('grape', l), 'accept');
    assert.equal(outcome('grapes', l), 'reject');
  });
});

describe('strict means strict', () => {
  // Security review #6: split words are a loose match, so strict terms must not get them.
  test('a strict long term does not match a split word', () => {
    const l = compileList({ terms: [{ term: 'chicken', match: 'strict' }] });
    assert.equal(outcome('chick en', l), 'accept');
    assert.equal(outcome('C H i c k e n', l), 'reject', 'spaced letters are still caught');
  });
});

describe('words hidden inside longer words', () => {
  const cheese = compileList({ terms: [{ term: 'cheese' }] });
  test('a long term inside a compound rejects', () => {
    for (const text of ['cheeseburger', 'I like cheeseburgers', 'supercheese', 'mega-cheeseburger', 'CH33SEBURGER']) {
      assert.equal(outcome(text, cheese), 'reject', text);
    }
  });
  test('spaced-out letters inside a compound reject', () => {
    assert.equal(outcome('c h e e s e b u r g e r', cheese), 'reject');
  });
  test('the hidden word still needs its repeated letters', () => {
    // "chese" collapses like "cheese" but is missing an e.
    assert.notEqual(outcome('cheseburger', cheese), 'reject');
  });
  test('a strict long term is not found inside other words', () => {
    const l = compileList({ terms: [{ term: 'cheese', match: 'strict' }] });
    assert.equal(outcome('cheeseburger', l), 'accept');
  });

  const anywhere = compileList({
    terms: [
      { term: 'cat', match: 'anywhere' },
      { term: 'boot', match: 'anywhere' },
      { term: 'kill time', match: 'anywhere' },
    ],
    allowlist: ['concatenate'],
  });
  test('"anywhere" finds a short term inside other words', () => {
    for (const text of ['catdog', 'tomcat', 'wildcats', 'bootcamp', 'x b00tlegx']) {
      assert.equal(outcome(text, anywhere), 'reject', text);
    }
  });
  test('"anywhere" keeps the double-letter rule and stays exact otherwise', () => {
    for (const text of ['botany', 'cart', 'cot', 'a cot and a cart']) assert.equal(outcome(text, anywhere), 'accept', text);
  });
  test('the allowlist rescues innocent words an "anywhere" term hides in', () => {
    assert.equal(outcome('concatenate the strings', anywhere), 'accept');
    assert.equal(outcome('concatenate the catdog', anywhere), 'reject');
  });
  test('"anywhere" does nothing extra for phrases', () => {
    assert.equal(anywhere.embedded.some((t) => t.key === 'kill time'), false);
    assert.equal(outcome('overkill timer', anywhere), 'accept');
  });
  test('"anywhere" on a long word keeps misspelling matching', () => {
    const l = compileList({ terms: [{ term: 'chicken', match: 'anywhere' }] });
    assert.equal(outcome('Cihcken', l), 'reject');
    assert.equal(outcome('chickenburger', l), 'reject');
  });
});

describe('phrases', () => {
  for (const text of ['kill time', 'KILL TIME', 'killtime', 'kill times', 'k i l l t i m e']) {
    test(`${JSON.stringify(text)} rejects`, () => assert.equal(outcome(text), 'reject'));
  }
  test('words in between break the phrase', () => assert.equal(outcome('kill the time'), 'accept'));
});

describe('"gaps" phrases', () => {
  const l = compileList({ terms: [{ term: 'feed duck', gaps: true }, { term: 'paint young swan', gaps: true }] });
  test('filler words may sit between the words', () => {
    for (const text of [
      'feed duck',
      'feed a duck',
      'He will feed the little ducks!',
      'f33d a duck',
      'feed 3 ducks',
      'feed some very small duck',
      'paint a young swan',
    ]) {
      assert.equal(outcome(text, l), 'reject', text);
    }
  });
  test('other words still break the phrase', () => {
    for (const text of ['feed my cat and duck', 'feed the hungry duck', 'duck feed', 'feed', 'feed the']) {
      assert.equal(outcome(text, l), 'accept', text);
    }
  });
  test('only a few fillers in a row are skipped', () => assert.equal(outcome('feed a a a a duck', l), 'accept'));
  test('other phrases stay adjacent only', () => {
    assert.equal(outcome('feed a duck', compileList({ terms: [{ term: 'feed duck' }] })), 'accept');
  });
});

describe('"whole" terms', () => {
  const l = compileList({ terms: [{ term: 'chicken', match: 'whole' }] });
  test('misspellings and endings are caught', () => {
    for (const text of ['chickens', 'Cihcken', 'c h i c k e n']) assert.equal(outcome(text, l), 'reject', text);
  });
  test('not found inside longer words', () => {
    assert.equal(outcome('chickenburger', l), 'accept');
  });
});

describe('plain numbers are not words', () => {
  // "8008" would read as "boob" in the letter view; on its own it's just a number.
  const l = compileList({ terms: [{ term: 'boob' }, { term: 'chicken' }] });
  test('a standalone number is accepted', () => {
    for (const text of ['He ate 8008 nuggets', '8008', 'call 8008.', 'room 8008, floor 2']) assert.equal(outcome(text, l), 'accept', text);
  });
  test('digits mixed into a word are still read as letters', () => {
    for (const text of ['b008', '8oo8', 'ch1ck3n', 'c h 1 c k 3 n']) assert.equal(outcome(text, l), 'reject', text);
  });
});

describe('numeric terms', () => {
  test('exact number rejects', () => assert.equal(outcome('code 1234 now'), 'reject'));
  test('longer numbers and lookalike words pass', () => {
    for (const text of ['12345', '01234', 'the lab']) assert.equal(outcome(text), 'accept', text);
  });
});

describe('thresholds and keys', () => {
  test('custom thresholds move the boundaries', () => {
    assert.equal(outcome('Chickan', list, { reject: 0.8, review: 0.5 }), 'reject');
    assert.equal(outcome('Chickan', list, { reject: 0.99, review: 0.9 }), 'accept');
  });
  test('defaults are 0.9 / 0.75', () => assert.deepEqual({ ...DEFAULT_THRESHOLDS }, { reject: 0.9, review: 0.75 }));
  test('a single q is not read as g ("groq" is not "grog")', () => {
    const l = compileList({ terms: [{ term: 'grog' }] });
    assert.equal(outcome('read the groq', l), 'accept');
  });
  test('termKey ignores case and leetspeak', () => assert.equal(termKey('Chicken'), termKey('CH1CKEN')));
  test('termKey rejects terms that are too short', () => {
    for (const bad of ['a', '!', '  ', '1']) assert.equal(termKey(bad), null, bad);
  });
  test('empty input is accepted', () => {
    assert.equal(outcome(''), 'accept');
    assert.equal(scan(undefined, list).outcome, 'accept');
  });
  test('later entries override earlier ones with the same key', () => {
    const l = compileList({ terms: [{ term: 'chicken' }, { term: 'CHICKEN', action: 'review' }] });
    assert.equal(l.size, 1);
    assert.equal(outcome('chicken', l), 'review');
  });
  test('invalid entries are skipped and counted', () => {
    const l = compileList({ terms: [{ term: 'a' }, null, { term: 42 }, { term: 'chicken' }] });
    assert.equal(l.size, 1);
    assert.equal(l.skipped, 3);
  });
});

describe('symbols used as letters, two in a row', () => {
  const l = compileList({ terms: [{ term: 'chilly' }, { term: 'butter' }] });
  test('inside a word or before its last letter they are still letters', () => {
    for (const text of ['chi!!y', 'chi||y', 'bu++er', 'BU++ER']) assert.equal(outcome(text, l), 'reject', text);
  });
  test('at the end of a word they are still punctuation', () => {
    for (const text of ['chilly!!', 'butter|| wow', 'so chilly!+!']) assert.equal(outcome(text, l), 'reject', text);
  });
});

describe('a server re-adding a shipped entry', () => {
  // Entries are chosen by their options, never typed.
  test('keeps the shipped "gaps" and "whole" options', async () => {
    process.env.ALLEGATIONS_DATA_FILE = join(mkdtempSync(join(tmpdir(), 'automod-')), 'data.json');
    const { screen, addTerm } = await import('./moderation.js');
    const { terms } = JSON.parse(readFileSync(new URL('./blacklist.default.json', import.meta.url), 'utf8'));
    const gaps = terms.find((t) => t.gaps);
    const [first, ...rest] = gaps.term.split(' ');
    const filled = `${first} a little ${rest.join(' ')}`;
    addTerm('1', { term: gaps.term, action: 'reject' }, 'mod');
    assert.equal(screen('1', filled).outcome, 'reject', 'gaps kept');

    const whole = terms.find((t) => t.match === 'whole' && t.term.length >= 6);
    const inside = `zz${whole.term}zz`;
    addTerm('1', { term: whole.term, action: 'reject' }, 'mod');
    assert.equal(screen('1', inside).outcome, 'accept', 'whole kept');
    addTerm('1', { term: whole.term, action: 'reject', match: 'fuzzy' }, 'mod');
    assert.equal(screen('1', inside).outcome, 'reject', "the mod's own match choice wins");
  });
});

describe('censored words', () => {
  const l = compileList({
    terms: [{ term: 'chicken' }, { term: 'cat' }, { term: 'feed duck', gaps: true }, { term: 'gizmo', action: 'review' }],
    allowlist: ['catz'],
  });
  test('mostly shown rejects, whichever symbol hides the letters', () => {
    for (const text of ['ch*cken', 'ch**k*n', 'c#icken', 'chi•ken', 'CH*CKENS', 'ch1ck*n', 'a c*t!', '**ch*cken**', 'ch*cken.']) {
      assert.equal(outcome(text, l), 'reject', text);
    }
  });
  test('works inside phrases, fillers included', () => {
    for (const text of ['f**d a d*ck', 'fe*d the little d*cks', 'feed a du*k']) assert.notEqual(outcome(text, l), 'accept', text);
    assert.equal(outcome('fe*d a du*k', l), 'reject');
  });
  test('half hidden is only a guess, so it goes to review', () => assert.equal(outcome('ch**k**', l), 'review'));
  test('a half-hidden word cannot lower the score of a clearer one', () => assert.equal(outcome('ch**k** and ch*cken', l), 'reject'));
  test('review-only terms stay review only', () => assert.equal(outcome('giz*o', l), 'review'));
  test('markdown around a whole sentence does not hide the last word', () => {
    for (const text of ['**Martin is a ch*cken**', '*such a c*t*', '**c*t**', 'so **ch*ck**** today']) {
      assert.equal(outcome(text, l), 'reject', text);
    }
    // A bolded plain word must not be read as that word plus hidden letters.
    const tar = compileList({ terms: [{ term: 'tards' }] });
    for (const text of ['**tar**', '**he likes tar**', '*tar* and feathers']) assert.equal(outcome(text, tar), 'accept', text);
  });
  test('an allowed censored spelling is left alone', () => {
    const allowing = compileList({ terms: [{ term: 'chicken' }], allowlist: ['ch**k**'] });
    assert.equal(outcome('a ch**k** and **ch**k**', allowing), 'accept');
    assert.equal(outcome('ch*cken', allowing), 'reject');
  });
  test('one visible letter, unlisted words and markdown are left alone', () => {
    for (const text of ['c******', '*at', 'h*llo M*rtin', '**bold** and *italic*', '5*3*2', 'C# and F#', 'chick* flick']) {
      assert.equal(outcome(text, l), 'accept', text);
    }
  });
});

describe('the shipped default list', () => {
  const raw = JSON.parse(readFileSync(new URL('./blacklist.default.json', import.meta.url), 'utf8'));
  const defaults = compileList(raw);

  test('every entry compiles', () => {
    assert.equal(defaults.skipped, 0);
    assert.equal(defaults.size, raw.terms.length);
  });

  // Every disguise below must still be caught. Messages show only the entry's index,
  // so a failure never prints the word itself.
  raw.terms.forEach((entry, index) => {
    if (/^\d+$/.test(entry.term)) return;
    // A review-only entry may legitimately be rejected when a disguise of it also spells
    // a reject-level entry (spaced-out phrases glue into one word), so allow either.
    const allowed = entry.action === 'review' ? ['review', 'reject'] : ['reject'];
    const letters = entry.term.replace(/\s+/g, '');
    const disguises = [
      entry.term.toUpperCase(),
      `Martin is a ${entry.term}.`,
      letters.split('').join(' '),
      letters.split('').join('.'),
      entry.term.replace(/o/g, '0').replace(/e/g, '3').replace(/a/g, '@'),
    ];
    test(`default entry #${index} is caught in disguise`, () => {
      for (const [i, text] of disguises.entries()) {
        const { outcome: got } = scan(text, defaults);
        assert.ok(allowed.includes(got), `disguise ${i} of entry #${index}: ${got}`);
      }
    });
  });

  // Entries are named by index only, like above.
  raw.terms.forEach((entry, index) => {
    if (!entry.gaps) return;
    test(`default entry #${index} is caught with filler words`, () => {
      const [first, ...rest] = entry.term.split(' ');
      for (const [i, text] of [`${first} a little ${rest.join(' ')}`, entry.term.split(' ').join(' the ')].entries()) {
        assert.equal(scan(text, defaults).outcome, entry.action ?? 'reject', `filler form ${i} of entry #${index}`);
      }
    });
  });

  // One hidden letter in the middle of the longest word must still be denied. By index only.
  raw.terms.forEach((entry, index) => {
    if (entry.action === 'review') return;
    const word = entry.term.split(' ').sort((a, b) => b.length - a.length)[0];
    if (!/^[a-z]{3,}$/.test(word)) return;
    test(`default entry #${index} is caught when censored`, () => {
      const censored = entry.term.replace(word, `${word[0]}*${word.slice(2)}`);
      assert.equal(scan(censored, defaults).outcome, 'reject', `censored form of entry #${index}`);
    });
  });

  // The mods asked for anything to do with children to be denied, even in a harmless sentence.
  test('words for children are denied, with their plurals and compounds', () => {
    for (const text of ['the kids', "Martin ate the kids' cookies", 'a toddler, two babies', 'his grandchildren', 'C H I L D', 'ch1ld', 'a little girl', 'k*ds']) {
      assert.equal(scan(text, defaults).outcome, 'reject', text);
    }
  });
  test('words that only look like them are not', () => {
    for (const text of ['just kidding', 'an orchid', 'the childish Rothschild', 'a killdeer', 'he babbles', 'teeny weeny']) {
      assert.equal(scan(text, defaults).outcome, 'accept', text);
    }
  });
  test('"minor" and "juvenile" go to the mods rather than being denied', () => {
    for (const text of ['a minor setback', 'such juvenile humour']) assert.equal(scan(text, defaults).outcome, 'review', text);
  });

  const sentences = [
    'Martin stole my sandwich at lunch.',
    'He went to Scunthorpe for a cocktail in the cockpit.',
    'The raccoon is sleeping in a cocoon next to the tycoon.',
    'Martin regards the speaker as a total disaster.',
    'We need a tray of crackers, spicy grapes and some spice.',
    'Japan and Pakistan played cricket in the rain.',
    'He has a bigger digger than the trigger happy tiger.',
    'Nigel went to Niger and Nigeria last summer.',
    'Martin ate the last chunky kitchen pie.',
    'Where is the whole polka band?',
    'He said the con men are among us.',
    'The ripple made the speaker restart the video.',
    'He is always tardy, the dastard, with mustard on his custard.',
    'Mongolia is home to a mongrel and a fishmonger.',
    'The pedal of the bike near the pedestrian crossing broke.',
    'He studied homo sapiens in his homework for the documentary.',
    'Martin went to Cumbria with a cucumber and some cumin.',
    'A darker shade of blue in the beaker.',
    'The negroni was great, said the bartender.',
    'I regard him highly as a therapist.',
    'The therapists accumulated a circumstance of documents.',
    'He uses an abacus about above the abode.',
    'He likes sambas and polkas, and the squads do squats.',
    'Martin drank a whole pint at the pub with his class.',
    'The assassination of the classic bass player shocked everyone.',
    'He played spaghetti western music on the porch.',
    'Martin said hello to the trainee at the station.',
    'This is a constitutional matter of great importance.',
    'The fire retardant protected the custard factory.',
    'Martin put a raccoon in the encyclopedia of torpedoes.',
    'He sniggered at the niggling problem.',
    'Martin cracked the case like a nutcracker on a firecracker.',
    'The sauerkraut tasted sour.',
    'He shouted heebie jeebies in Yiddish.',
    'Martin parked in the wrong spot again.',
    'Martin ate my cookies and blamed the dog.',
    'Martin keeps saying he is the best at Mario Kart.',
    'He wore the same socks three days in a row!!!',
    'Martin claims 2 + 2 = 5 and that 1234 is not his PIN.',
    "Martin's speech at the meeting was 45 minutes long.",
    'He left the oven on and burned the toast at 7:30.',
    'Martin cheated at chess, monopoly and uno.',
    'Martin is secretly a Manchester United fan.',
    'He told everyone the moon landing was filmed in his garage.',
    'Martin microwaved fish in the office kitchen.',
    'Martin replied all to the company-wide email.',
    'He took the last slice and said nothing.',
    'Martin can not parallel park to save his life.',
    'He said pineapple belongs on pizza, which is a crime.',
    'He got lost in IKEA for three hours.',
    'M*rtin said f*ck and sh*t, what a b*tch of a day.',
    'This is **very** important and *totally* true, C# and all.',
    'Damn, h*ll, cr*p, d*ck, p*ss, a*s, tw*t, w*nker, b*stard, pr*ck.',
    'Martin was rapping and wrapping all night.',
    'His favourite rapper only eats lollies.',
    'He saw a psychotherapist in Montenegro.',
    "Martin's japes never end.",
    'He gets 12 cps on his mouse.',
    'Martin groomed his dog and touched the ceiling.',
    'A touching story about a man who lost a balloon.',
    'He was only kidding, and a killdeer flew past the childish Rothschild.',
    'Martin babbles about his teeny weeny orchid and chess wins.',
    'Martin was left unmolested by the geese.',
    'Martin is secretly attracted to the office printer.',
    'He walked his dog past the sheep and the puppies.',
    'Martin fed my cat, two ponies and a very small duck.',
    'He mated my horse in chess and then ate a hot dog.',
    'Martin rode a donkey to the zoo to see the zoologist.',
  ];
  for (const sentence of sentences) {
    test(`ordinary sentence passes: ${sentence.slice(0, 40)}`, () => {
      const r = scan(sentence, defaults);
      assert.equal(r.outcome, 'accept', `${r.outcome} via ${r.match?.how} (${r.match?.category}) score ${r.score}`);
    });
  }
});
