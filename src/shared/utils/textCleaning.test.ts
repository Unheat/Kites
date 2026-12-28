import { describe, it, expect } from 'vitest';
import { sanitizeTypesetText, compactSpecialSymbols, isScanlatorWatermark, isThoughtBubbleTailOrnament, isStandaloneDigitOrOrnamentNoise, isStandaloneDigitOrParticleNoise, cleanStrayOcrArtifacts, isOnomatopoeiaOrShout, isNonLatinSource, isCyrillicSource, isThaiSource, isLatinSource, isCjkSource, hasNativeScriptForLang, stripTrailingWatermarkDebris, isStandaloneNoiseStroke, isComicLetteringFont, formatComicLetteringCasing, CJK_SCRIPT_REGEX, isUntranslatedEcho, isSourceScriptEcho } from './textCleaning';

describe('textCleaning', () => {
  describe('isOnomatopoeiaOrShout (text_clean.rs:148 port)', () => {
    it('detects CJK action SFX and interjections', () => {
      expect(isOnomatopoeiaOrShout('轰！')).toBe(true);
      expect(isOnomatopoeiaOrShout('啪')).toBe(true);
      expect(isOnomatopoeiaOrShout('啊！')).toBe(true);
      // Plain 啊/哇 without ! is dialogue
      expect(isOnomatopoeiaOrShout('啊')).toBe(false);
    });

    it('detects repeated sounds and Korean SFX', () => {
      expect(isOnomatopoeiaOrShout('ゴゴゴ')).toBe(true);
      expect(isOnomatopoeiaOrShout('두근두근')).toBe(true);
      expect(isOnomatopoeiaOrShout('쾅!')).toBe(true);
      // Conversational imperative guard
      expect(isOnomatopoeiaOrShout('快走快走')).toBe(false);
    });

    it('detects Latin shouts and rejects dialogue', () => {
      // unique letters <= 2, or H/O + all-O prolongation (faithful to source logic)
      expect(isOnomatopoeiaOrShout('HOOO')).toBe(true);
      expect(isOnomatopoeiaOrShout('WAAA!')).toBe(true);
      expect(isOnomatopoeiaOrShout('OOOH')).toBe(true);
      expect(isOnomatopoeiaOrShout('Hello')).toBe(false);
      expect(isOnomatopoeiaOrShout('wait')).toBe(false);
    });

    it('detects Cyrillic SFX words and rejects ordinary Cyrillic dialogue', () => {
      expect(isOnomatopoeiaOrShout('хлоп')).toBe(true);
      expect(isOnomatopoeiaOrShout('бум')).toBe(true);
      expect(isOnomatopoeiaOrShout('ах')).toBe(true);
      expect(isOnomatopoeiaOrShout('тя-янь')).toBe(true);
      expect(isOnomatopoeiaOrShout('БУМ!')).toBe(true);
      expect(isOnomatopoeiaOrShout('привет')).toBe(false);
    });

    it('detects three- and four-character repeated-sound patterns with the conversational guard', () => {
      expect(isOnomatopoeiaOrShout('轰隆隆')).toBe(true);
      expect(isOnomatopoeiaOrShout('轰轰隆隆')).toBe(true);
      expect(isOnomatopoeiaOrShout('轰隆轰隆')).toBe(true);
      expect(isOnomatopoeiaOrShout('ゴゴㅇ')).toBe(true);
      expect(isOnomatopoeiaOrShout('快跑快跑')).toBe(false);
    });

    it('enforces Latin shout letter-count boundaries and digit-letter confusion', () => {
      expect(isOnomatopoeiaOrShout('HO')).toBe(false);
      expect(isOnomatopoeiaOrShout('HOOOOOOO')).toBe(true);
      expect(isOnomatopoeiaOrShout('HOOOOOOOO')).toBe(false);
      expect(isOnomatopoeiaOrShout('H000')).toBe(true);
    });

    it('returns false for empty and whitespace input', () => {
      expect(isOnomatopoeiaOrShout('')).toBe(false);
      expect(isOnomatopoeiaOrShout('   ')).toBe(false);
    });
  });

  describe('isStandaloneDigitOrParticleNoise (lang.rs:85 port, any-length variant)', () => {
    it('detects digit+particle strings of any length', () => {
      expect(isStandaloneDigitOrParticleNoise('8.0')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('500')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('0°0')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('HOSPITAL')).toBe(false);
      expect(isStandaloneDigitOrParticleNoise('hello')).toBe(false);
    });

    it('treats empty input as noise and rejects digit-free strings', () => {
      expect(isStandaloneDigitOrParticleNoise('')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('   ')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('°°')).toBe(false);
    });

    it('accepts negative, decimal, grouped, and colon-separated numeric forms', () => {
      expect(isStandaloneDigitOrParticleNoise('-5')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('3.14')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('1,000')).toBe(true);
      expect(isStandaloneDigitOrParticleNoise('12:30')).toBe(true);
    });
  });

  describe('stripTrailingWatermarkDebris (text_clean.rs:503 port)', () => {
    it('cuts fused Latin watermark suffix from a native line', () => {
      const r = stripTrailingWatermarkDebris('别吵！colamanga.com', 'ja');
      expect(r.text).toBe('别吵！');
      expect(r.keepRatio).toBeLessThan(1.0);
      expect(r.keepRatio).toBeGreaterThan(0.10);
    });

    it('inactive for Latin sources and pure-Latin lines', () => {
      expect(stripTrailingWatermarkDebris('hello colamanga.com', 'en').keepRatio).toBe(1.0);
      expect(stripTrailingWatermarkDebris('colamanga.com', 'ja').keepRatio).toBe(1.0);
    });

    it('keeps normal dialogue untouched', () => {
      expect(stripTrailingWatermarkDebris('ここで待って…', 'ja')).toEqual({ text: 'ここで待って…', keepRatio: 1.0 });
    });

    it('keeps only the native first line of a two-line watermark', () => {
      expect(stripTrailingWatermarkDebris('别吵！\ncolamanga.com', 'ja')).toEqual({ text: '别吵！', keepRatio: 3 / 17 });
    });

    it('trims separators before measuring the Latin suffix', () => {
      expect(stripTrailingWatermarkDebris('别吵！·colamanga.com', 'ja')).toEqual({ text: '别吵！', keepRatio: 3 / 17 });
    });

    it('keeps suffixes shorter than two characters or containing non-ASCII', () => {
      expect(stripTrailingWatermarkDebris('别吵！a', 'ja')).toEqual({ text: '别吵！a', keepRatio: 1.0 });
      expect(stripTrailingWatermarkDebris('别吵！©©', 'ja')).toEqual({ text: '别吵！©©', keepRatio: 1.0 });
    });

    it('defaults undefined lang to CJK routing and leaves empty input untouched', () => {
      expect(stripTrailingWatermarkDebris('别吵！colamanga.com')).toEqual({ text: '别吵！', keepRatio: 3 / 16 });
      expect(stripTrailingWatermarkDebris('', 'ja')).toEqual({ text: '', keepRatio: 1.0 });
      expect(stripTrailingWatermarkDebris('   ', 'ja')).toEqual({ text: '   ', keepRatio: 1.0 });
    });
  });

  describe('source-language routing (lang.rs port)', () => {
    it('classifies non-Latin sources', () => {
      expect(isNonLatinSource('ja')).toBe(true);
      expect(isNonLatinSource('zh-CN')).toBe(true);
      expect(isNonLatinSource('ko')).toBe(true);
      expect(isNonLatinSource('ru')).toBe(true);
      expect(isNonLatinSource('th')).toBe(true);
      expect(isNonLatinSource('en')).toBe(false);
      // Faithful to source: 'vi' is not in XianScan's Latin list -> classified non-Latin
      expect(isNonLatinSource('vi')).toBe(true);
      expect(isNonLatinSource(undefined)).toBe(true); // source default: auto -> CJK
      expect(isNonLatinSource('auto')).toBe(true);
      expect(isNonLatinSource('RU')).toBe(true);
      expect(isNonLatinSource('fr')).toBe(false);
      expect(isNonLatinSource('de')).toBe(false);
      expect(isNonLatinSource('ar')).toBe(true);
      expect(isNonLatinSource('hi')).toBe(true);
    });

    it('classifies Cyrillic, Thai, Latin, and CJK source ids case-insensitively', () => {
      expect(isCyrillicSource('RU')).toBe(true);
      expect(isCyrillicSource('ru_RU')).toBe(true);
      expect(isCyrillicSource('en')).toBe(false);
      expect(isCyrillicSource(undefined)).toBe(false);
      expect(isThaiSource('TH')).toBe(true);
      expect(isThaiSource('th_TH')).toBe(true);
      expect(isThaiSource('en')).toBe(false);
      expect(isLatinSource('EN')).toBe(true);
      expect(isLatinSource('en_US')).toBe(true);
      expect(isLatinSource('french')).toBe(true);
      expect(isLatinSource('ja')).toBe(false);
      expect(isLatinSource(undefined)).toBe(false);
      expect(isCjkSource('ZH_cn')).toBe(true);
      expect(isCjkSource('auto')).toBe(true);
      expect(isCjkSource('')).toBe(true);
      expect(isCjkSource('ru')).toBe(false);
      expect(isCjkSource('th')).toBe(false);
    });

    it('detects native script per source language', () => {
      expect(hasNativeScriptForLang('한국어', 'ko')).toBe(true);
      expect(hasNativeScriptForLang('HOSPITAL', 'ko')).toBe(false);
      expect(hasNativeScriptForLang('ひらがな', 'ja')).toBe(true);
      expect(hasNativeScriptForLang('英雄', 'zh')).toBe(true);
      expect(hasNativeScriptForLang('привет', 'ru')).toBe(true);
      expect(hasNativeScriptForLang('آسف', 'ar')).toBe(true);
      expect(hasNativeScriptForLang('hello', 'ar')).toBe(false);
      expect(hasNativeScriptForLang('नमस्ते', 'hi')).toBe(true);
      expect(hasNativeScriptForLang('hello', 'hi')).toBe(false);
      expect(hasNativeScriptForLang('שלום', 'he')).toBe(true);
      expect(hasNativeScriptForLang('γειά', 'el')).toBe(true);
      expect(hasNativeScriptForLang('hello', 'en')).toBe(true);
      // Unknown/auto source: CJK counts as native, Latin does not
      expect(hasNativeScriptForLang('待って', undefined)).toBe(true);
      expect(hasNativeScriptForLang('hello', undefined)).toBe(false);
    });

    it('routes Thai, Arabic-script, Devanagari, Hebrew, and Greek prefixes', () => {
      expect(hasNativeScriptForLang('สวัสดี', 'th')).toBe(true);
      expect(hasNativeScriptForLang('hello', 'th')).toBe(false);
      expect(hasNativeScriptForLang('سلام', 'fa')).toBe(true);
      expect(hasNativeScriptForLang('hello', 'fa')).toBe(false);
      expect(hasNativeScriptForLang('سلام', 'ur')).toBe(true);
      expect(hasNativeScriptForLang('नमस्ते', 'mr')).toBe(true);
      expect(hasNativeScriptForLang('नमस्ते', 'ne')).toBe(true);
      expect(hasNativeScriptForLang('hello', 'mr')).toBe(false);
      expect(hasNativeScriptForLang('hello', 'el')).toBe(false);
      expect(hasNativeScriptForLang('hello', 'he')).toBe(false);
      expect(hasNativeScriptForLang('γειά', 'he')).toBe(false);
      expect(hasNativeScriptForLang('שלום', 'el')).toBe(false);
    });

    it('distinguishes zh-CN Han-only, ja kana-only, and ko Han-or-Hangul', () => {
      expect(hasNativeScriptForLang('英雄', 'zh-CN')).toBe(true);
      expect(hasNativeScriptForLang('ひらがな', 'zh-CN')).toBe(false);
      expect(hasNativeScriptForLang('カタカナ', 'ja')).toBe(true);
      expect(hasNativeScriptForLang('hello', 'ja')).toBe(false);
      expect(hasNativeScriptForLang('英雄', 'ko')).toBe(true);
      expect(hasNativeScriptForLang('ひらがな', 'ko')).toBe(false);
      expect(hasNativeScriptForLang('hello', 'ru')).toBe(false);
      expect(hasNativeScriptForLang('hello', 'zh')).toBe(false);
    });
  });

  describe('cleanStrayOcrArtifacts', () => {
    it('strips trailing digit runs after ellipsis', () => {
      expect(cleanStrayOcrArtifacts('ちょっと…200000')).toBe('ちょっと…');
      expect(cleanStrayOcrArtifacts('wait.500')).toBe('wait.');
    });

    it('trims trailing slash debris', () => {
      expect(cleanStrayOcrArtifacts('trust/')).toBe('trust');
      expect(cleanStrayOcrArtifacts('go \\')).toBe('go');
    });

    it('leaves normal dialogue untouched', () => {
      expect(cleanStrayOcrArtifacts('ここで待って…？')).toBe('ここで待って…？');
      expect(cleanStrayOcrArtifacts('wait... for me')).toBe('wait... for me');
    });

    it('strips only circle-like digit runs of three to eight characters', () => {
      expect(cleanStrayOcrArtifacts('ちょっと…22')).toBe('ちょっと…22');
      expect(cleanStrayOcrArtifacts('ちょっと…222')).toBe('ちょっと…');
      expect(cleanStrayOcrArtifacts('ちょっと…22222222')).toBe('ちょっと…');
      expect(cleanStrayOcrArtifacts('ちょっと…222222222')).toBe('ちょっと…222222222');
      expect(cleanStrayOcrArtifacts('ちょっと…1234')).toBe('ちょっと…1234');
    });

    it('strips repeated ellipsis-attached digit runs and handles empty input', () => {
      expect(cleanStrayOcrArtifacts('待って……200000')).toBe('待って……');
      expect(cleanStrayOcrArtifacts('a…200…300')).toBe('a…200…');
      expect(cleanStrayOcrArtifacts('')).toBe('');
      expect(cleanStrayOcrArtifacts('   ')).toBe('');
    });
  });

  describe('sanitizeTypesetText', () => {
    it('normalizes CJK quotes and tildes for Western text', () => {
      expect(sanitizeTypesetText('「Hello there」')).toBe('"Hello there"');
      expect(sanitizeTypesetText('It’s fine〜')).toBe("It's fine~");
    });

    it('strips markdown bold, italic, and backticks defensively', () => {
      expect(sanitizeTypesetText('**Preface**')).toBe('Preface');
      expect(sanitizeTypesetText('**Welcome to "Sweet Garden"** *(designed for adult care)*')).toBe('Welcome to "Sweet Garden" (designed for adult care)');
      expect(sanitizeTypesetText('`code` and *italic* and _text_')).toBe('code and italic and text');
    });

    it('collapses spaced OCR letters without touching contractions', () => {
      expect(sanitizeTypesetText('H E L L O')).toBe('HELLO');
      expect(sanitizeTypesetText("D O N ' T")).toBe("DON ' T");
    });

    it('does not uppercase content', () => {
      expect(sanitizeTypesetText('wait here')).toBe('wait here');
    });

    it('cleans repeated punctuation artifacts', () => {
      expect(sanitizeTypesetText('Wow, !')).toBe('Wow!');
      expect(sanitizeTypesetText('Okay,, really')).toBe('Okay, really');
    });

    it('preserves middle dot in names while converting full-width periods', () => {
      expect(sanitizeTypesetText('John・Smith')).toBe('John・Smith');
      expect(sanitizeTypesetText('End．Start')).toBe('End.Start');
    });

    it('preserves CJK quotes and interpuncts in Korean text', () => {
      expect(sanitizeTypesetText('「한국어 대화」')).toBe('「한국어 대화」');
      expect(sanitizeTypesetText('김・철수')).toBe('김・철수');
    });

    it('leaves real CJK text intact aside from whitespace/tilde', () => {
      expect(sanitizeTypesetText('それはない～')).toBe('それはない~');
      expect(sanitizeTypesetText('それは  ない')).toBe('それは ない');
    });

    it('returns empty input unchanged and strips triple markdown decorators', () => {
      expect(sanitizeTypesetText('')).toBe('');
      expect(sanitizeTypesetText('***bold***')).toBe('bold');
      expect(sanitizeTypesetText('___under___')).toBe('under');
    });

    it('converts CJK brackets and curly quotes for Western text', () => {
      expect(sanitizeTypesetText('【Note】《Title》')).toBe('[Note]"Title"');
      expect(sanitizeTypesetText('“Hi” ‘ok’')).toBe('"Hi" \'ok\'');
    });

    it('removes trailing commas and turns ellipsis-comma into a space', () => {
      expect(sanitizeTypesetText('Wait,')).toBe('Wait');
      expect(sanitizeTypesetText('Hmm…, what')).toBe('Hmm… what');
    });
  });

  describe('compactSpecialSymbols', () => {
    it('compacts spaced dots and ellipses', () => {
      expect(compactSpecialSymbols('. . .')).toBe('…');
      expect(compactSpecialSymbols('... ...')).toBe('……');
    });

    it('compacts ASCII and CJK exclamation, question, and tilde chains', () => {
      expect(compactSpecialSymbols('! ! ! !')).toBe('!!!!');
      expect(compactSpecialSymbols('? ? ?')).toBe('???');
      expect(compactSpecialSymbols('！ ！ ！')).toBe('！！！');
      expect(compactSpecialSymbols('？ ？')).toBe('？？');
      expect(compactSpecialSymbols('~ ~')).toBe('~~');
    });

    it('preserves ASCII spaces after punctuation for Western word wrap', () => {
      expect(compactSpecialSymbols('Teacher, please')).toBe('Teacher, please');
      expect(compactSpecialSymbols('Wait! Now.')).toBe('Wait! Now.');
    });

    it('compacts two-dot and four-dot runs and handles empty input', () => {
      expect(compactSpecialSymbols('Wait..')).toBe('Wait…');
      expect(compactSpecialSymbols('Wait....')).toBe('Wait….');
      expect(compactSpecialSymbols('')).toBe('');
    });

    it('removes full-width spaces after punctuation', () => {
      expect(compactSpecialSymbols('Wait!　Now')).toBe('Wait!Now');
      expect(compactSpecialSymbols('Wait,　please')).toBe('Wait,please');
    });
  });

  describe('noise predicates', () => {
    it('detects scanlator watermarks', () => {
      expect(isScanlatorWatermark('baozimh.com')).toBe(true);
      expect(isScanlatorWatermark('Scanlated by Team X')).toBe(true);
      expect(isScanlatorWatermark('公众号')).toBe(true);
      expect(isScanlatorWatermark('I could not win!')).toBe(false);
    });

    it('detects URL, Chinese group, and case-insensitive credit watermarks', () => {
      expect(isScanlatorWatermark('https://example.com/page')).toBe(true);
      expect(isScanlatorWatermark('www.site.net')).toBe(true);
      expect(isScanlatorWatermark('discord.gg/abc')).toBe(true);
      expect(isScanlatorWatermark('patreon.com/artist')).toBe(true);
      expect(isScanlatorWatermark('t.me/channel')).toBe(true);
      expect(isScanlatorWatermark('汉化组')).toBe(true);
      expect(isScanlatorWatermark('严禁转载')).toBe(true);
      expect(isScanlatorWatermark('未完待续')).toBe(true);
      expect(isScanlatorWatermark('SCANLATED BY TEAM')).toBe(true);
      expect(isScanlatorWatermark('Translated by')).toBe(true);
    });

    it('returns false for empty and whitespace watermark input', () => {
      expect(isScanlatorWatermark('')).toBe(false);
      expect(isScanlatorWatermark('   ')).toBe(false);
    });

    it('detects thought bubble tail ornaments', () => {
      expect(isThoughtBubbleTailOrnament('0OO')).toBe(true);
      expect(isThoughtBubbleTailOrnament('ooo')).toBe(true);
      expect(isThoughtBubbleTailOrnament('●●●')).toBe(true);
      expect(isThoughtBubbleTailOrnament('Hello')).toBe(false);
    });

    it('detects pure ellipsis, single circle, and mixed 0oO. ornaments', () => {
      expect(isThoughtBubbleTailOrnament('……')).toBe(true);
      expect(isThoughtBubbleTailOrnament('...')).toBe(true);
      expect(isThoughtBubbleTailOrnament('○')).toBe(true);
      expect(isThoughtBubbleTailOrnament('0oO.')).toBe(true);
      expect(isThoughtBubbleTailOrnament('')).toBe(false);
      expect(isThoughtBubbleTailOrnament('   ')).toBe(false);
    });

    it('rejects mixed ornaments longer than eight characters', () => {
      expect(isThoughtBubbleTailOrnament('○.○.○.○.○')).toBe(false);
    });

    it('detects ornament and circle-set digit noise, keeps meaningful numbers', () => {
      expect(isStandaloneDigitOrOrnamentNoise('……')).toBe(true);
      expect(isStandaloneDigitOrOrnamentNoise('0000')).toBe(true);
      expect(isStandaloneDigitOrOrnamentNoise('2358')).toBe(true);
      expect(isStandaloneDigitOrOrnamentNoise('9999')).toBe(true);
      expect(isStandaloneDigitOrOrnamentNoise('0oO')).toBe(true);
      // Meaningful numbers survive (per approved plan; pure digits still die later
      // via Cotrans isValuableText when they are noise)
      expect(isStandaloneDigitOrOrnamentNoise('365')).toBe(false);
      expect(isStandaloneDigitOrOrnamentNoise('100')).toBe(false);
      expect(isStandaloneDigitOrOrnamentNoise('Ch 100')).toBe(false);
    });

    it('treats empty input as noise and enforces digit-run and circle boundaries', () => {
      expect(isStandaloneDigitOrOrnamentNoise('')).toBe(true);
      expect(isStandaloneDigitOrOrnamentNoise('   ')).toBe(true);
      expect(isStandaloneDigitOrOrnamentNoise('23589')).toBe(false);
      expect(isStandaloneDigitOrOrnamentNoise('1234')).toBe(false);
      expect(isStandaloneDigitOrOrnamentNoise('○.○')).toBe(false);
    });
  });

  describe('isStandaloneNoiseStroke (speedline noise mitigation)', () => {
    it('detects single and repeated CJK / box-drawing stroke noise', () => {
      // Single-stroke CJK kanji / radicals misread on sword slashes and speedlines
      expect(isStandaloneNoiseStroke('一')).toBe(true);
      expect(isStandaloneNoiseStroke('丨')).toBe(true);
      expect(isStandaloneNoiseStroke('丿')).toBe(true);
      expect(isStandaloneNoiseStroke('丶')).toBe(true);
      expect(isStandaloneNoiseStroke('乙')).toBe(true);
      expect(isStandaloneNoiseStroke('亅')).toBe(true);
      expect(isStandaloneNoiseStroke('乚')).toBe(true);
      expect(isStandaloneNoiseStroke('乛')).toBe(true);
      expect(isStandaloneNoiseStroke('二')).toBe(true);
      expect(isStandaloneNoiseStroke('ニ')).toBe(true);

      // Box drawing and pipe strokes
      expect(isStandaloneNoiseStroke('─')).toBe(true);
      expect(isStandaloneNoiseStroke('━')).toBe(true);
      expect(isStandaloneNoiseStroke('│')).toBe(true);
      expect(isStandaloneNoiseStroke('┃')).toBe(true);
      expect(isStandaloneNoiseStroke('|')).toBe(true);

      // Repeated strokes with whitespace
      expect(isStandaloneNoiseStroke('一一')).toBe(true);
      expect(isStandaloneNoiseStroke(' 一 ')).toBe(true);
      expect(isStandaloneNoiseStroke('─━')).toBe(true);
      expect(isStandaloneNoiseStroke('│┃')).toBe(true);
    });

    it('rejects legitimate text and numbers containing 一', () => {
      expect(isStandaloneNoiseStroke('一人')).toBe(false);
      expect(isStandaloneNoiseStroke('一日')).toBe(false);
      expect(isStandaloneNoiseStroke('第一話')).toBe(false);
      expect(isStandaloneNoiseStroke('世界一')).toBe(false);
      expect(isStandaloneNoiseStroke('こんにちは')).toBe(false);
      expect(isStandaloneNoiseStroke('Hello')).toBe(false);
      expect(isStandaloneNoiseStroke('123')).toBe(false);
      expect(isStandaloneNoiseStroke('')).toBe(false);
    });

    it('accepts vertical-form strokes and rejects whitespace-only or mixed letter input', () => {
      expect(isStandaloneNoiseStroke('︱')).toBe(true);
      expect(isStandaloneNoiseStroke('︳')).toBe(true);
      expect(isStandaloneNoiseStroke('   ')).toBe(false);
      expect(isStandaloneNoiseStroke('一A')).toBe(false);
      expect(isStandaloneNoiseStroke('─x')).toBe(false);
    });
  });

  describe('CJK_SCRIPT_REGEX', () => {
    it('matches actual CJK scripts only, never ASCII punctuation', () => {
      expect(CJK_SCRIPT_REGEX.test("There's no other way!")).toBe(false);
      expect(CJK_SCRIPT_REGEX.test("don't…")).toBe(false);
      expect(CJK_SCRIPT_REGEX.test('待って')).toBe(true);
      expect(CJK_SCRIPT_REGEX.test('英雄')).toBe(true);
    });
  });

  describe('comic lettering conventions', () => {
    it('detects comic lettering font presets', () => {
      expect(isComicLetteringFont('"CC Wild Words", sans-serif')).toBe(true);
      expect(isComicLetteringFont('Anime Ace 2.0')).toBe(true);
      expect(isComicLetteringFont('Comic Sans MS')).toBe(true);
      expect(isComicLetteringFont('Arial, Helvetica, sans-serif')).toBe(false);
      expect(isComicLetteringFont('Noto Sans CJK')).toBe(false);
    });

    it('matches Comic Neue, Bangers, and Kites Comic case-insensitively', () => {
      expect(isComicLetteringFont('Comic Neue')).toBe(true);
      expect(isComicLetteringFont('Bangers')).toBe(true);
      expect(isComicLetteringFont('Kites Comic')).toBe(true);
      expect(isComicLetteringFont('comic sans ms')).toBe(true);
      expect(isComicLetteringFont('BANGERS')).toBe(true);
      expect(isComicLetteringFont('')).toBe(false);
    });

    it('applies crossbar I rule only for comic fonts', () => {
      // For non-comic font: text is unchanged
      expect(formatComicLetteringCasing('I think this is it.', false)).toBe('I think this is it.');

      // For comic font: converts to uppercase, but uses stick 'i' inside words and crossbar 'I' for pronoun
      const formatted = formatComicLetteringCasing('I think this is it.', true);
      expect(formatted).toBe('I THiNK THiS iS iT.');

      // Contractions: I'M, I'LL, I'D, I'VE keep crossbar I
      expect(formatComicLetteringCasing("I'm sure I'll win!", true)).toBe("I'M SURE I'LL WiN!");

      // Acronyms keep crossbar I
      expect(formatComicLetteringCasing('FBI and CIA agents with AI', true)).toBe('FBI AND CIA AGENTS WiTH AI');
    });

    it('keeps UFO, DNA, VIP, ID, I\'D, and I\'VE crossbar I and uppercases lowercase input', () => {
      expect(formatComicLetteringCasing('UFO DNA VIP ID', true)).toBe('UFO DNA VIP ID');
      expect(formatComicLetteringCasing("I'd say I've won", true)).toBe("I'D SAY I'VE WON");
      expect(formatComicLetteringCasing('i think so', true)).toBe('I THiNK SO');
    });

    it('returns empty and CJK text unchanged', () => {
      expect(formatComicLetteringCasing('', true)).toBe('');
      expect(formatComicLetteringCasing('你好', true)).toBe('你好');
    });
  });
});

describe('isUntranslatedEcho', () => {
  it('counts a verbatim copy as untranslated', () => {
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想題以限C的人啊', 'en')).toBe(true);
  });

  it('catches the near-echo that string equality missed', () => {
    // Measured under an auto source language: one glyph normalized, still Chinese, "translated" to
    // every exact-match check.
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想题以限C的人啊', 'en')).toBe(true);
  });

  it('accepts a real translation', () => {
    expect(isUntranslatedEcho('殷想題以限C的人啊', 'I was thinking to limit the person they caught', 'en')).toBe(false);
  });

  it('flags verbatim Latin copies as untranslated echoes', () => {
    expect(isUntranslatedEcho('OK', 'OK', 'en')).toBe(true);
    expect(isUntranslatedEcho('Chapter 12', 'Chapter 12', 'en')).toBe(true);
  });

  it('does not flag a CJK answer when the target language is CJK', () => {
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想题以限C的人啊', 'zh')).toBe(false);
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想题以限C的人啊', 'ja')).toBe(false);
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想题以限C的人啊', 'ko')).toBe(false);
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想题以限C的人啊', 'ZH')).toBe(false);
  });

  it('normalizes target case, defaults undefined target to en, and handles empty input', () => {
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想题以限C的人啊', 'EN')).toBe(true);
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷想题以限C的人啊')).toBe(true);
    expect(isUntranslatedEcho('  hello  ', 'hello')).toBe(true);
    expect(isUntranslatedEcho('', 'hello')).toBe(false);
    expect(isUntranslatedEcho('hello', '')).toBe(false);
    expect(isUntranslatedEcho('   ', 'hello')).toBe(false);
  });

  it('returns false when the answer has no CJK or Latin letters', () => {
    expect(isUntranslatedEcho('殷想題以限C的人啊', '123!?', 'en')).toBe(false);
  });

  it('flags an answer at exactly half CJK letters and clears just below', () => {
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷a', 'en')).toBe(true);
    expect(isUntranslatedEcho('殷想題以限C的人啊', '殷ab', 'en')).toBe(false);
  });
});

describe('isSourceScriptEcho', () => {
  it('catches an Arabic answer to an Arabic source, which the CJK check cannot see', () => {
    // Measured on a 0.8B model: Arabic -> Vietnamese answered 5 of 6 slots in Arabic, and every
    // slot was accepted because no gate measured non-CJK scripts.
    expect(isSourceScriptEcho('آسف لأنني جعلتك تنتظر', 'بلا، لأنني سأحزن', 'vi')).toBe(true);
    expect(isSourceScriptEcho('إذن تعال إلى هنا', 'إذن تعال إلى هنا', 'vi')).toBe(true);
  });

  it('catches Cyrillic, Thai and Devanagari answers left in the source script', () => {
    expect(isSourceScriptEcho('Прости, я опоздал', 'Прости, я опоздал', 'en')).toBe(true);
    expect(isSourceScriptEcho('ขอโทษที่ทำให้รอ', 'ขอโทษที่ทำให้รอ', 'en')).toBe(true);
    expect(isSourceScriptEcho('माफ़ करना', 'माफ़ करना', 'en')).toBe(true);
  });

  it('accepts a real translation into another script', () => {
    expect(isSourceScriptEcho('آسف لأنني جعلتك تنتظر', 'Xin lỗi vì khiến bạn phải chờ', 'vi')).toBe(false);
    expect(isSourceScriptEcho('Прости, я опоздал', 'Sorry I am late', 'en')).toBe(false);
    // A borrowed name inside an otherwise translated answer is not an echo.
    expect(isSourceScriptEcho('آسف', 'Xin lỗi Rio', 'vi')).toBe(false);
  });

  it('does not flag an answer when the target shares the source script', () => {
    expect(isSourceScriptEcho('Прости, я опоздал', 'Вибач, я запізнився', 'uk')).toBe(false);
    expect(isSourceScriptEcho('殷想題以限C的人啊', '殷想题以限C的人啊', 'ja')).toBe(false);
  });

  it('does not apply to a Latin source', () => {
    expect(isSourceScriptEcho('Second text', 'and the second', 'en')).toBe(false);
  });

  it('catches Hebrew and Greek answers left in the source script', () => {
    expect(isSourceScriptEcho('שלום לך', 'שלום', 'en')).toBe(true);
    expect(isSourceScriptEcho('γειά σου', 'γειά', 'en')).toBe(true);
  });

  it('flags verbatim non-Latin and Latin copies', () => {
    expect(isSourceScriptEcho('שלום לך', 'שלום לך', 'en')).toBe(true);
    expect(isSourceScriptEcho('Second text', 'Second text', 'en')).toBe(true);
  });

  it('returns false for empty input and whitespace-only source', () => {
    expect(isSourceScriptEcho('', 'hello')).toBe(false);
    expect(isSourceScriptEcho('hello', '')).toBe(false);
    expect(isSourceScriptEcho('   ', 'hello')).toBe(false);
  });

  it('does not judge a Latin-dominant source', () => {
    expect(isSourceScriptEcho('Hello world', 'Привет', 'en')).toBe(false);
    expect(isSourceScriptEcho('abЖ', 'ЖЖ', 'en')).toBe(false);
  });

  it('picks the first family in source order on a tie', () => {
    expect(isSourceScriptEcho('Жא', 'ЖЖ', 'en')).toBe(true);
  });

  it('returns false when the answer has no family or Latin letters', () => {
    expect(isSourceScriptEcho('Прости, я опоздал', '123!?', 'en')).toBe(false);
  });

  it('flags an answer at exactly half family letters and clears just below', () => {
    expect(isSourceScriptEcho('Прости', 'Жa', 'en')).toBe(true);
    expect(isSourceScriptEcho('Прости', 'Жab', 'en')).toBe(false);
  });

  it('exempts same-family targets including fa, ur, th, hi, he, and el', () => {
    expect(isSourceScriptEcho('سلام دنیا', 'سلام', 'fa')).toBe(false);
    expect(isSourceScriptEcho('سلام دنیا', 'سلام', 'ur')).toBe(false);
    expect(isSourceScriptEcho('سلام دنیا', 'سلام', 'FA')).toBe(false);
    expect(isSourceScriptEcho('ขอโทษที่ทำให้รอ', 'ขอโทษ', 'th')).toBe(false);
    expect(isSourceScriptEcho('माफ़ करना', 'माफ़', 'hi')).toBe(false);
    expect(isSourceScriptEcho('שלום לך', 'שלום', 'he')).toBe(false);
    expect(isSourceScriptEcho('γειά σου', 'γειά', 'el')).toBe(false);
  });

  it('treats auto target as having no same-family exemption', () => {
    expect(isSourceScriptEcho('سلام دنیا', 'سلام', 'auto')).toBe(true);
  });
});
