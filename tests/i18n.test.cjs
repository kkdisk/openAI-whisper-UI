"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../app/static/i18n.js"), "utf8");

function setup({ stored = null, navLang = undefined, blocked = false } = {}) {
  const values = new Map(stored === null ? [] : [["local-transcript.lang", stored]]);
  const listeners = {};
  const windowListeners = {};
  const controlListeners = {};
  const control = {
    value: "zh-Hant",
    addEventListener(event, cb) {
      controlListeners[event] = cb;
    },
  };
  const elements = new Map([["uiLang", control]]);
  const textEls = [];
  const placeholderEls = [];
  const ariaEls = [];
  const titleEls = [];
  const document = {
    cookie: "",
    readyState: "loading",
    documentElement: { lang: "zh-Hant" },
    getElementById: (id) => elements.get(id) ?? null,
    addEventListener(event, cb) {
      listeners[event] = cb;
    },
    querySelectorAll(sel) {
      if (sel === "[data-i18n]") return textEls;
      if (sel === "[data-i18n-placeholder]") return placeholderEls;
      if (sel === "[data-i18n-aria-label]") return ariaEls;
      if (sel === "[data-i18n-title]") return titleEls;
      return [];
    },
  };
  const window = {
    addEventListener(event, cb) {
      windowListeners[event] = cb;
    },
  };
  const context = vm.createContext({
    document,
    window,
    Intl,
    navigator: navLang === undefined ? {} : { language: navLang },
  });
  Object.defineProperty(context, "localStorage", {
    get() {
      if (blocked) throw new Error("storage blocked");
      return {
        getItem: (k) => values.get(k) ?? null,
        setItem: (k, v) => values.set(k, v),
      };
    },
  });
  vm.runInContext(source, context);
  return {
    i18n: context.I18N,
    document,
    control,
    values,
    textEls,
    placeholderEls,
    ariaEls,
    ready() {
      listeners.DOMContentLoaded?.();
    },
    choose(lang) {
      control.value = lang;
      controlListeners.change?.();
    },
    storage(key, newValue) {
      windowListeners.storage?.({ key, newValue });
    },
  };
}

test("zh-Hant and en dictionaries define identical keys", () => {
  const { i18n } = setup();
  const zhKeys = Object.keys(i18n.messages["zh-Hant"]).sort();
  const enKeys = Object.keys(i18n.messages.en).sort();
  assert.deepEqual(enKeys, zhKeys);
  assert.ok(zhKeys.length > 100);
});

test("language preference follows stored value first, then navigator.language", () => {
  assert.equal(setup({ navLang: "en-US" }).i18n.getLang(), "en");
  assert.equal(setup({ navLang: "zh-TW" }).i18n.getLang(), "zh-Hant");
  assert.equal(setup({ navLang: "ja-JP" }).i18n.getLang(), "en");
  assert.equal(setup({ stored: "zh-Hant", navLang: "en-US" }).i18n.getLang(), "zh-Hant");
  assert.equal(setup({ stored: "invalid", navLang: "en-GB" }).i18n.getLang(), "en");
});

test("setLang updates document.lang, cookie, localStorage, DOM nodes, and listeners", () => {
  const ui = setup();
  const textNode = { dataset: { i18n: "btn.start" }, textContent: "" };
  const inputNode = {
    dataset: { i18nPlaceholder: "search.placeholder" },
    setAttribute(k, v) {
      this[k] = v;
    },
  };
  const ariaNode = {
    dataset: { i18nAriaLabel: "search.prev" },
    setAttribute(k, v) {
      this[k] = v;
    },
  };
  ui.textEls.push(textNode);
  ui.placeholderEls.push(inputNode);
  ui.ariaEls.push(ariaNode);
  ui.ready();

  let observed = [];
  ui.i18n.onChange((lang) => observed.push(lang));
  ui.choose("en");

  assert.equal(ui.i18n.getLang(), "en");
  assert.equal(ui.document.documentElement.lang, "en");
  assert.equal(ui.values.get("local-transcript.lang"), "en");
  assert.match(ui.document.cookie, /ui_lang=en/);
  assert.equal(textNode.textContent, "Start Transcription");
  assert.equal(inputNode.placeholder, "Search transcript");
  assert.equal(ariaNode["aria-label"], "Previous match");
  assert.deepEqual(observed, ["en"]);
});

test("t() interpolates variables and errorText() translates error codes in English", () => {
  const { i18n } = setup({ stored: "en" });
  assert.equal(i18n.t("status.queuedPos", { pos: 3 }), "Queued · #3");
  assert.equal(i18n.errorText("prompt_limit", "中文原訊息"), "Proper-noun prompt exceeds the 200-token limit. Please shorten it.");
  assert.equal(i18n.errorText("unknown_code", "後端訊息"), "後端訊息");

  const zh = setup({ stored: "zh-Hant" }).i18n;
  assert.equal(zh.errorText("prompt_limit", "具體提示"), "具體提示");
});

test("storage events synchronize language across tabs without failing when storage is blocked", () => {
  const ui = setup({ stored: "zh-Hant" });
  ui.ready();
  ui.storage("unrelated", "en");
  assert.equal(ui.i18n.getLang(), "zh-Hant");
  ui.storage("local-transcript.lang", "en");
  assert.equal(ui.i18n.getLang(), "en");
  assert.equal(ui.control.value, "en");

  const blocked = setup({ blocked: true, navLang: "en-US" });
  blocked.i18n.setLang("zh-Hant");
  assert.equal(blocked.i18n.getLang(), "zh-Hant");
});
