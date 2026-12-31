import { describe, it, expect } from 'vitest';
import {
  isBicameralScript,
  isAllCapsComicLettering,
  toSentenceCase,
  normalizeSourceCasingForMt,
  normalizeTargetCasing,
  capitalizeWord,
} from './casingNormalization';

describe('casingNormalization', () => {
  describe('isBicameralScript', () => {
    it.each([
      ['en', true],
      ['vi', true],
      ['fr', true],
      ['es', true],
      ['de', true],
      ['ru', true],
      ['el', true],
      ['en-US', true],
      ['zh-CN', false],
      ['ja', false],
      ['zh', false],
      ['ko', false],
      ['ar', false],
      ['hi', false],
      ['th', false],
    ])('classifies ISO code %s as bicameral=%s', (code, expected) => {
      expect(isBicameralScript(code)).toBe(expected);
    });

    it('falls back to sample text script detection when langCode is auto or undefined', () => {
      expect(isBicameralScript('auto', 'HELLO WORLD')).toBe(true);
      expect(isBicameralScript('auto', 'Привет мир')).toBe(true);
      expect(isBicameralScript('auto', 'Γειά σου κόσμε')).toBe(true);
      expect(isBicameralScript('auto', 'ここ暑いっしょ？')).toBe(false);
      expect(isBicameralScript('auto', '你好世界')).toBe(false);
      expect(isBicameralScript('auto', '안녕하세요')).toBe(false);
      expect(isBicameralScript(undefined, 'مرحبا بالعالم')).toBe(false);
    });

    it('normalizes code casing/separators and breaks mixed-script ties toward bicameral', () => {
      expect(isBicameralScript('EN')).toBe(true);
      expect(isBicameralScript('en_US')).toBe(true);
      expect(isBicameralScript('ZH-TW')).toBe(false);
      expect(isBicameralScript('xx')).toBe(false);
      expect(isBicameralScript('auto', 'Aあ')).toBe(true);
      expect(isBicameralScript('auto', 'ABあ')).toBe(true);
      expect(isBicameralScript('auto', 'Aあい')).toBe(false);
      expect(isBicameralScript('auto', '123 !?')).toBe(false);
    });
  });

  describe('isAllCapsComicLettering', () => {
    it('detects all-caps Western comic lettering', () => {
      expect(isAllCapsComicLettering('LOOKS LIKE MOM HIT FINGERNAILS INTO HEAD HUH?')).toBe(true);
      expect(isAllCapsComicLettering('WELL THEN, SHALL WE WALK TO MOMMY ROOM RIGHT AWAY?')).toBe(true);
      expect(isAllCapsComicLettering('DID YOU MISS US? YOU WANTED TO MEET YOUR MOMMIES AGAIN')).toBe(true);
    });

    it('rejects normal mixed-case or sentence-case dialogue', () => {
      expect(isAllCapsComicLettering("It's hot here, isn't it? Let's go somewhere cool~?")).toBe(false);
      expect(isAllCapsComicLettering('Looks like mom hit fingernails into head huh?')).toBe(false);
      expect(isAllCapsComicLettering('Trông như mẹ đánh móng tay vào đầu hả?')).toBe(false);
    });

    it('rejects short shouts and onomatopoeia to protect SFX', () => {
      expect(isAllCapsComicLettering('KYAAA!')).toBe(false);
      expect(isAllCapsComicLettering('HOOO!')).toBe(false);
      expect(isAllCapsComicLettering('WAAA!')).toBe(false);
    });

    it('rejects unicase Japanese/Chinese dialogue', () => {
      expect(isAllCapsComicLettering('ここ暑いっしょ？')).toBe(false);
      expect(isAllCapsComicLettering('ずっと1人で すっぽかされた？')).toBe(false);
    });

    it('rejects empty, short, and too-few-letter strings', () => {
      expect(isAllCapsComicLettering('')).toBe(false);
      expect(isAllCapsComicLettering('   ')).toBe(false);
      expect(isAllCapsComicLettering('AB')).toBe(false);
      expect(isAllCapsComicLettering('ABC')).toBe(false);
      expect(isAllCapsComicLettering('123 !?')).toBe(false);
    });

    it('requires two words or six letters for a single-word shout', () => {
      expect(isAllCapsComicLettering('HELLO')).toBe(false);
      expect(isAllCapsComicLettering('WELCOME')).toBe(true);
    });

    it('applies the uppercase ratio threshold and honors a custom threshold', () => {
      expect(isAllCapsComicLettering('ABCDEFG abc')).toBe(true);
      expect(isAllCapsComicLettering('ABCDEF abcd')).toBe(false);
      expect(isAllCapsComicLettering('Hello WORLD')).toBe(false);
      expect(isAllCapsComicLettering('Hello WORLD', 0.5)).toBe(true);
    });
  });

  describe('capitalizeWord and toSentenceCase', () => {
    it('capitalizes standard words correctly', () => {
      expect(capitalizeWord('hello')).toBe('Hello');
      expect(capitalizeWord('WORLD')).toBe('World');
      expect(capitalizeWord('"dialogue"')).toBe('"Dialogue"');
    });

    it.each(['FBI', 'CIA', 'DNA', 'AI', 'OK'])('preserves protected acronym %s in all-caps', (acronym) => {
      expect(capitalizeWord(acronym)).toBe(acronym);
    });

    it('handles English pronoun I and contractions', () => {
      expect(capitalizeWord('i')).toBe('I');
      expect(capitalizeWord("I'M")).toBe("I'm");
      expect(capitalizeWord("i'll")).toBe("I'll");
      expect(capitalizeWord("I’VE")).toBe("I’ve");
      expect(capitalizeWord("I'D")).toBe("I'd");
      expect(capitalizeWord("i'm")).toBe("I'm");
    });

    it('lowercases protected acronyms when preserveAcronyms is false', () => {
      expect(capitalizeWord('FBI', false)).toBe('Fbi');
    });

    it('does not uppercase ordinary words that collide with acronym spellings', () => {
      expect(capitalizeWord('us')).toBe('Us');
      expect(capitalizeWord('who')).toBe('Who');
      expect(capitalizeWord('am')).toBe('Am');
      expect(capitalizeWord('mr')).toBe('Mr');
      expect(toSentenceCase('Tell us what you saw and am I ok'))
        .toBe('Tell us what you saw and am I ok');
    });

    it('converts multi-word all-caps strings into natural sentence case', () => {
      expect(toSentenceCase('LOOKS LIKE MOM HIT FINGERNAILS INTO HEAD HUH?'))
        .toBe('Looks like mom hit fingernails into head huh?');
      expect(toSentenceCase('THE FBI AND CIA ARE INVESTIGATING THE UFO.'))
        .toBe('The FBI and CIA are investigating the UFO.');
      expect(toSentenceCase("I'M SORRY! I DIDN'T MEAN TO HURT YOU!"))
        .toBe("I'm sorry! I didn't mean to hurt you!");
      expect(toSentenceCase('CHAPTER V OF THE STORY.'))
        .toBe('Chapter V of the story.');
      expect(toSentenceCase('WELCOME TO ACT X.'))
        .toBe('Welcome to act X.');
    });

    it('resets sentence case on newlines and ellipses and handles mixed-case input', () => {
      expect(toSentenceCase('')).toBe('');
      expect(toSentenceCase('HELLO\nWORLD')).toBe('Hello\nWorld');
      expect(toSentenceCase('HELLO…WORLD')).toBe('Hello…World');
      expect(toSentenceCase('hello WORLD')).toBe('Hello world');
      expect(toSentenceCase('WELL-KNOWN HERO')).toBe('Well-known hero');
    });
  });

  describe('normalizeSourceCasingForMt (Pre-MT)', () => {
    it('normalizes all-caps English comic text to sentence case', () => {
      const input = 'LOOKS LIKE MOM HIT FINGERNAILS INTO HEAD HUH?';
      const output = normalizeSourceCasingForMt(input, 'en');
      expect(output).toBe('Looks like mom hit fingernails into head huh?');
    });

    it('preserves mixed-case English text untouched', () => {
      const input = "It's hot here, isn't it? Let's go somewhere cool~?";
      expect(normalizeSourceCasingForMt(input, 'en')).toBe(input);
    });

    it.each([
      ['ja', 'ここ暑いっしょ？ 涼しいとこ行こ〜？'],
      ['zh', '你好，今天天气真好！'],
      ['ko', '안녕하세요! 오늘 날씨가 좋네요.'],
    ])('leaves %s sources completely untouched', (lang, text) => {
      expect(normalizeSourceCasingForMt(text, lang)).toBe(text);
    });

    it('keeps ordinary all-caps words in sentence case instead of treating them as acronyms', () => {
      expect(normalizeSourceCasingForMt('WHO ARE YOU?', 'en')).toBe('Who are you?');
      expect(normalizeSourceCasingForMt('TELL US WHAT YOU SAW!', 'en')).toBe('Tell us what you saw!');
      expect(normalizeSourceCasingForMt('MR SMITH WENT HOME', 'en')).toBe('Mr smith went home');
    });

    it('normalizes Cyrillic and French all-caps comic scans', () => {
      const ruText = 'СМОТРИ ЧТО МАМА СДЕЛАЛА!';
      expect(normalizeSourceCasingForMt(ruText, 'ru')).toBe('Смотри что мама сделала!');

      const frText = 'REGARDE CE QUE MAMAN A FAIT!';
      expect(normalizeSourceCasingForMt(frText, 'fr')).toBe('Regarde ce que maman a fait!');
    });

    it('leaves empty, whitespace, and short all-caps text untouched', () => {
      expect(normalizeSourceCasingForMt('', 'en')).toBe('');
      expect(normalizeSourceCasingForMt('   ', 'en')).toBe('   ');
      expect(normalizeSourceCasingForMt('HELLO', 'en')).toBe('HELLO');
    });

    it('falls back to sample-text script detection when sourceLang is omitted', () => {
      expect(normalizeSourceCasingForMt('HELLO WORLD')).toBe('Hello world');
    });
  });

  describe('normalizeTargetCasing (Post-MT Frankenstein Guard)', () => {
    it('fixes exact reported Frankenstein Vietnamese output', () => {
      const input = 'A-ARA-ARA, Trông NHƯ MẸ ĐÁNH MÓNG TAY VÀO ĐẦU HẢ?';
      const output = normalizeTargetCasing(input, 'vi');
      expect(output).toBe('A-ARA-ARA, Trông như mẹ đánh móng tay vào đầu hả?');
    });

    it('fixes Frankenstein French and Spanish outputs', () => {
      const frInput = 'Regarde COMMENT MAMAN FAIT ÇA!';
      expect(normalizeTargetCasing(frInput, 'fr')).toBe('Regarde comment maman fait ça!');

      const esInput = 'Parece QUE MAMÁ PINTÓ LAS UÑAS?';
      expect(normalizeTargetCasing(esInput, 'es')).toBe('Parece que mamá pintó las uñas?');
    });

    it('preserves clean natural sentence case untouched', () => {
      const cleanVi = 'Trông như mẹ đánh móng tay vào đầu hả?';
      expect(normalizeTargetCasing(cleanVi, 'vi')).toBe(cleanVi);

      const cleanEn = "It's hot here, isn't it? Let's go somewhere cool~?";
      expect(normalizeTargetCasing(cleanEn, 'en')).toBe(cleanEn);
    });

    it('preserves legitimate protected acronyms in mixed text', () => {
      const input = 'Trông NHƯ ĐIỆP VIÊN CỦA FBI VÀ CIA!';
      const output = normalizeTargetCasing(input, 'vi');
      expect(output).toBe('Trông như điệp viên của FBI và CIA!');
    });

    it('preserves genuine shouts / sound effects', () => {
      expect(normalizeTargetCasing('KYAAA!', 'en')).toBe('KYAAA!');
      expect(normalizeTargetCasing('HOOO!', 'en')).toBe('HOOO!');
    });

    it('leaves unicase Japanese / Chinese targets completely untouched', () => {
      const jaText = 'お母さんが頭に爪を打ったように見えるの？';
      expect(normalizeTargetCasing(jaText, 'ja')).toBe(jaText);
      const zhText = '妈妈好像在头上钉了指甲？';
      expect(normalizeTargetCasing(zhText, 'zh')).toBe(zhText);
    });

    it('handles German umlauts and Spanish inverted marks correctly', () => {
      const deText = 'SCHAU WIE DIE MÄDCHEN ÜBERALL HINRENNEN!';
      expect(normalizeSourceCasingForMt(deText, 'de')).toBe('Schau wie die mädchen überall hinrennen!');

      const esFrankenstein = '¡Mira CÓMO CORREN LAS CHICAS!';
      expect(normalizeTargetCasing(esFrankenstein, 'es')).toBe('¡Mira cómo corren las chicas!');
    });

    it('handles multi-sentence all-caps strings with periods and questions', () => {
      const multi = 'WELL THEN. SHALL WE GO? YES, RIGHT AWAY!';
      expect(normalizeSourceCasingForMt(multi, 'en'))
        .toBe('Well then. Shall we go? Yes, right away!');
    });

    it('converts a fully uppercase three-or-more-word target to sentence case', () => {
      expect(normalizeTargetCasing('LOOKS LIKE MOM HIT FINGERNAILS', 'en'))
        .toBe('Looks like mom hit fingernails');
    });

    it('sentence-cases all-caps targets containing protected acronyms', () => {
      expect(normalizeTargetCasing('THE FBI AND CIA ARE INVESTIGATING THE UFO.', 'en'))
        .toBe('The FBI and CIA are investigating the UFO.');
      expect(normalizeTargetCasing('TELL US WHAT YOU SAW', 'en'))
        .toBe('Tell us what you saw');
      expect(normalizeTargetCasing('WHO ARE YOU?', 'en')).toBe('Who are you?');
    });

    it('leaves one- and two-word all-caps targets unchanged', () => {
      expect(normalizeTargetCasing('HELLO', 'en')).toBe('HELLO');
      expect(normalizeTargetCasing('HELLO WORLD', 'en')).toBe('HELLO WORLD');
    });

    it('leaves uppercase words before the first sentence-case word unchanged', () => {
      expect(normalizeTargetCasing('NHƯ MẸ Trông', 'vi')).toBe('NHƯ MẸ Trông');
    });

    it('leaves empty and whitespace-only targets untouched', () => {
      expect(normalizeTargetCasing('', 'en')).toBe('');
      expect(normalizeTargetCasing('   ', 'en')).toBe('   ');
    });
  });
});
