(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // packages/destiny-engine/src/astrology/chart-facts.ts
  var ORB_TABLE = {
    conjunction: 8,
    opposition: 8,
    square: 6,
    trine: 6,
    sextile: 4
  };
  var ORB_TABLE_VERSION = "2026-07-26-v1";

  // packages/destiny-engine/src/astrology/zh-names.ts
  var PLANET_CN = {
    sun: "\u592A\u9633",
    moon: "\u6708\u4EAE",
    mercury: "\u6C34\u661F",
    venus: "\u91D1\u661F",
    mars: "\u706B\u661F",
    jupiter: "\u6728\u661F",
    saturn: "\u571F\u661F",
    uranus: "\u5929\u738B\u661F",
    neptune: "\u6D77\u738B\u661F",
    pluto: "\u51A5\u738B\u661F"
  };
  var ZODIAC_CN = {
    aries: "\u767D\u7F8A\u5EA7",
    taurus: "\u91D1\u725B\u5EA7",
    gemini: "\u53CC\u5B50\u5EA7",
    cancer: "\u5DE8\u87F9\u5EA7",
    leo: "\u72EE\u5B50\u5EA7",
    virgo: "\u5904\u5973\u5EA7",
    libra: "\u5929\u79E4\u5EA7",
    scorpio: "\u5929\u874E\u5EA7",
    sagittarius: "\u5C04\u624B\u5EA7",
    capricorn: "\u6469\u7FAF\u5EA7",
    aquarius: "\u6C34\u74F6\u5EA7",
    pisces: "\u53CC\u9C7C\u5EA7"
  };
  var ASPECT_CN = {
    conjunction: "\u5408\u76F8",
    sextile: "\u516D\u5408",
    square: "\u5211\u76F8",
    trine: "\u62F1\u76F8",
    opposition: "\u5BF9\u51B2"
  };
  var ZODIAC_ORDER = [
    "aries",
    "taurus",
    "gemini",
    "cancer",
    "leo",
    "virgo",
    "libra",
    "scorpio",
    "sagittarius",
    "capricorn",
    "aquarius",
    "pisces"
  ];

  // packages/destiny-engine/src/astrology/interpretation.ts
  var SIGN_ELEMENT = {
    aries: "fire",
    leo: "fire",
    sagittarius: "fire",
    taurus: "earth",
    virgo: "earth",
    capricorn: "earth",
    gemini: "air",
    libra: "air",
    aquarius: "air",
    cancer: "water",
    scorpio: "water",
    pisces: "water"
  };
  var PLANET_THEME = {
    sun: "\u6838\u5FC3\u81EA\u6211",
    moon: "\u60C5\u7EEA\u9700\u8981",
    mercury: "\u601D\u8003\u4E0E\u8868\u8FBE",
    venus: "\u7231\u4E0E\u5BA1\u7F8E",
    mars: "\u884C\u52A8\u4E0E\u6B32\u671B",
    jupiter: "\u4FE1\u5FF5\u4E0E\u673A\u9047",
    saturn: "\u8D23\u4EFB\u4E0E\u8FB9\u754C",
    uranus: "\u72EC\u7ACB\u4E0E\u6539\u53D8",
    neptune: "\u68A6\u60F3\u4E0E\u76F4\u89C9",
    pluto: "\u8F6C\u5316\u4E0E\u6DF1\u5EA6"
  };
  var SIGN_STYLE = {
    aries: "\u76F4\u63A5\u800C\u6025\u5207",
    taurus: "\u7F13\u6162\u800C\u6301\u4E45",
    gemini: "\u7075\u6D3B\u800C\u597D\u5947",
    cancer: "\u7EC6\u817B\u800C\u4FDD\u62A4",
    leo: "\u660E\u4EAE\u800C\u9A84\u50B2",
    virgo: "\u7EC6\u81F4\u800C\u52A1\u5B9E",
    libra: "\u4F18\u96C5\u800C\u6743\u8861",
    scorpio: "\u6DF1\u523B\u800C\u5F3A\u70C8",
    sagittarius: "\u81EA\u7531\u800C\u4E50\u89C2",
    capricorn: "\u514B\u5236\u800C\u6709\u8BA1\u5212",
    aquarius: "\u72EC\u7ACB\u800C\u524D\u77BB",
    pisces: "\u67D4\u8F6F\u800C\u5171\u60C5"
  };
  function planetPlainSentence(body, sign) {
    return `\u4F60\u7684${PLANET_THEME[body]}\uFF0C\u503E\u5411\u4EE5${SIGN_STYLE[sign]}\u7684\u65B9\u5F0F\u5448\u73B0\u3002`;
  }
  var SUN_READINGS = {
    aries: { plain: "\u4F60\u4E60\u60EF\u5148\u505A\u518D\u8BF4\uFF0C\u51B2\u5728\u524D\u9762\u662F\u4F60\u7684\u8212\u9002\u533A\u3002", action: "\u7EC3\u4E60\u5728\u5F00\u53E3\u524D\u5148\u6570\u4E09\u79D2\uFF0C\u8BA9\u5224\u65AD\u8FFD\u4E0A\u884C\u52A8\u3002" },
    taurus: { plain: "\u4F60\u8981\u7684\u662F\u770B\u5F97\u89C1\u6478\u5F97\u7740\u7684\u8E0F\u5B9E\uFF0C\u6162\uFF0C\u4F46\u4E0D\u662F\u62D6\u5EF6\u3002", action: "\u7EC3\u4E60\u6BCF\u5468\u7559\u4E00\u4EF6\u4E0D\u4E3A\u7ED3\u679C\u3001\u53EA\u4E3A\u559C\u6B22\u7684\u4E8B\u3002" },
    gemini: { plain: "\u4F60\u7684\u8111\u5B50\u4E00\u76F4\u5728\u8F6C\uFF0C\u597D\u5947\u662F\u4F60\u548C\u4E16\u754C\u4E4B\u95F4\u7684\u8FDE\u63A5\u7EBF\u3002", action: "\u7EC3\u4E60\u628A\u4E00\u4E2A\u60F3\u6CD5\u8BB2\u5B8C\uFF0C\u518D\u5F00\u59CB\u4E0B\u4E00\u4E2A\u8BDD\u9898\u3002" },
    cancer: { plain: "\u4F60\u7528\u7167\u987E\u522B\u4EBA\u6765\u8868\u8FBE\u5728\u4E4E\uFF0C\u4E5F\u5BB9\u6613\u628A\u81EA\u5DF1\u6392\u5728\u6700\u540E\u3002", action: "\u7EC3\u4E60\u6BCF\u5929\u95EE\u4E00\u6B21\u81EA\u5DF1\uFF1A\u6211\u73B0\u5728\u611F\u89C9\u600E\u4E48\u6837\u3002" },
    leo: { plain: "\u4F60\u9700\u8981\u88AB\u770B\u89C1\uFF0C\u4E5F\u613F\u610F\u4E3A\u8BA4\u53EF\u7684\u4EBA\u5168\u529B\u4EE5\u8D74\u3002", action: "\u7EC3\u4E60\u628A\u638C\u58F0\u5206\u4E00\u534A\u7ED9\u5E55\u540E\uFF0C\u5305\u62EC\u90A3\u4E2A\u52AA\u529B\u7684\u81EA\u5DF1\u3002" },
    virgo: { plain: "\u4F60\u770B\u5F97\u89C1\u522B\u4EBA\u5FFD\u7565\u7684\u7EC6\u8282\uFF0C\u4E60\u60EF\u7528\u628A\u4E8B\u60C5\u505A\u597D\u6765\u8BC1\u660E\u4EF7\u503C\u3002", action: "\u7EC3\u4E60\u63A5\u53D7\u300C\u8DB3\u591F\u597D\u300D\uFF0C\u628A\u6311\u5254\u7559\u4E00\u534A\u7ED9\u6E29\u67D4\u3002" },
    libra: { plain: "\u4F60\u4E60\u60EF\u5148\u7167\u987E\u6C14\u6C1B\uFF0C\u518D\u7167\u987E\u81EA\u5DF1\u3002", action: "\u7EC3\u4E60\u5728\u9644\u548C\u522B\u4EBA\u4E4B\u524D\uFF0C\u5148\u8BF4\u4E00\u53E5\u300C\u6211\u7684\u60F3\u6CD5\u662F\u300D\u3002" },
    scorpio: { plain: "\u4F60\u7231\u5F97\u6DF1\u3001\u8BB0\u5F97\u4E45\uFF0C\u4FE1\u4EFB\u5BF9\u4F60\u6765\u8BF4\u5F88\u8D35\u3002", action: "\u7EC3\u4E60\u628A\u300C\u6211\u6CA1\u4E8B\u300D\u6362\u6210\u300C\u6211\u9700\u8981\u4E00\u70B9\u65F6\u95F4\u300D\u3002" },
    sagittarius: { plain: "\u4F60\u9700\u8981\u610F\u4E49\u611F\uFF0C\u81EA\u7531\u5BF9\u4F60\u4E0D\u662F\u9009\u9879\uFF0C\u800C\u662F\u6C27\u6C14\u3002", action: "\u7EC3\u4E60\u628A\u8FDC\u65B9\u62C6\u6210\u8FD9\u4E00\u5468\u5C31\u80FD\u505A\u7684\u4E00\u5C0F\u6B65\u3002" },
    capricorn: { plain: "\u4F60\u4E60\u60EF\u7528\u625B\u4F4F\u4E00\u5207\u6765\u8BC1\u660E\u53EF\u9760\uFF0C\u5F88\u5C11\u558A\u7D2F\u3002", action: "\u7EC3\u4E60\u628A\u300C\u6211\u81EA\u5DF1\u6765\u300D\u6362\u6210\u300C\u5E2E\u6211\u4E00\u4E0B\u300D\u3002" },
    aquarius: { plain: "\u4F60\u7AD9\u5728\u4EBA\u7FA4\u91CC\uFF0C\u5FC3\u91CC\u4FDD\u6301\u7740\u4E00\u70B9\u6E05\u9192\u7684\u8DDD\u79BB\u3002", action: "\u7EC3\u4E60\u5728\u8868\u8FBE\u89C2\u70B9\u65F6\uFF0C\u4E5F\u8BF4\u4E00\u53E5\u81EA\u5DF1\u7684\u611F\u53D7\u3002" },
    pisces: { plain: "\u4F60\u5929\u751F\u80FD\u611F\u77E5\u522B\u4EBA\u7684\u60C5\u7EEA\uFF0C\u4E5F\u5BB9\u6613\u628A\u81EA\u5DF1\u5F04\u4E22\u3002", action: "\u7EC3\u4E60\u6BCF\u5929\u7559\u5341\u5206\u949F\uFF0C\u5206\u6E05\u54EA\u4E9B\u60C5\u7EEA\u662F\u81EA\u5DF1\u7684\u3002" }
  };
  var MOON_READINGS = {
    aries: { plain: "\u60C5\u7EEA\u6765\u5F97\u5FEB\u4E5F\u53BB\u5F97\u5FEB\uFF0C\u4F60\u9700\u8981\u7ACB\u523B\u88AB\u56DE\u5E94\u3002", action: "\u7EC3\u4E60\u53D1\u706B\u524D\u5148\u8BF4\uFF1A\u6211\u73B0\u5728\u6709\u70B9\u6025\u3002" },
    taurus: { plain: "\u7A33\u5B9A\u7684\u5173\u7CFB\u548C\u719F\u6089\u7684\u5473\u9053\uFF0C\u6700\u80FD\u5B89\u629A\u4F60\u3002", action: "\u7EC3\u4E60\u5728\u53D8\u5316\u91CC\u7ED9\u81EA\u5DF1\u7559\u4E00\u4E2A\u4E0D\u53D8\u7684\u5C0F\u4EEA\u5F0F\u3002" },
    gemini: { plain: "\u628A\u611F\u53D7\u8BF4\u51FA\u6765\u3001\u804A\u6E05\u695A\uFF0C\u4F60\u7684\u60C5\u7EEA\u624D\u7B97\u771F\u7684\u8FC7\u53BB\u3002", action: "\u7EC3\u4E60\u627E\u4E00\u4E2A\u80FD\u542C\u4F60\u8BB2\u5B8C\u518D\u56DE\u5E94\u7684\u4EBA\u3002" },
    cancer: { plain: "\u4F60\u9700\u8981\u4E00\u4E2A\u5B8C\u5168\u653E\u677E\u7684\u89D2\u843D\uFF0C\u548C\u5C11\u6570\u771F\u6B63\u4EB2\u8FD1\u7684\u4EBA\u3002", action: "\u7EC3\u4E60\u76F4\u63A5\u8BF4\u300C\u966A\u6211\u4E00\u4E0B\u300D\uFF0C\u800C\u4E0D\u662F\u7B49\u522B\u4EBA\u53D1\u73B0\u3002" },
    leo: { plain: "\u88AB\u5938\u5956\u548C\u88AB\u91CD\u89C6\uFF0C\u662F\u4F60\u7684\u60C5\u7EEA\u5145\u7535\u5B9D\u3002", action: "\u7EC3\u4E60\u5148\u81EA\u5DF1\u80AF\u5B9A\u81EA\u5DF1\uFF0C\u518D\u7B49\u522B\u4EBA\u7684\u638C\u58F0\u3002" },
    virgo: { plain: "\u628A\u4E1C\u897F\u6536\u62FE\u6574\u9F50\u3001\u628A\u95EE\u9898\u60F3\u6E05\u695A\uFF0C\u4F60\u624D\u4F1A\u5B89\u5FC3\u3002", action: "\u7EC3\u4E60\u5141\u8BB8\u623F\u95F4\u4E71\u4E00\u5929\uFF0C\u89C2\u5BDF\u4E0D\u5B89\u5176\u5B9E\u4F1A\u8FC7\u53BB\u3002" },
    libra: { plain: "\u548C\u8C10\u7684\u5173\u7CFB\u662F\u4F60\u7684\u6C27\u6C14\uFF0C\u51B2\u7A81\u4F1A\u8BA9\u4F60\u5185\u8017\u5F88\u4E45\u3002", action: "\u7EC3\u4E60\u628A\u300C\u968F\u4FBF\u300D\u6362\u6210\u300C\u6211\u66F4\u60F3\u8981\u8FD9\u4E2A\u300D\u3002" },
    scorpio: { plain: "\u4F60\u9700\u8981\u7684\u662F\u6DF1\u5EA6\u8FDE\u63A5\uFF0C\u6D45\u5BD2\u6684\u6EE1\u8DB3\u4E0D\u4E86\u4F60\u3002", action: "\u7EC3\u4E60\u5728\u4FE1\u4EFB\u7684\u4EBA\u9762\u524D\uFF0C\u5148\u8BF4\u51FA\u4E00\u70B9\u70B9\u771F\u8BDD\u3002" },
    sagittarius: { plain: "\u7A7A\u95F4\u611F\u5BF9\u4F60\u5F88\u91CD\u8981\uFF0C\u88AB\u7BA1\u592A\u591A\u4F1A\u89C9\u5F97\u95F7\u3002", action: "\u7EC3\u4E60\u544A\u8BC9\u4EB2\u8FD1\u7684\u4EBA\uFF1A\u6211\u9700\u8981\u7684\u662F\u4FE1\u4EFB\uFF0C\u4E0D\u662F\u76D1\u7763\u3002" },
    capricorn: { plain: "\u628A\u60C5\u7EEA\u8F6C\u5316\u6210\u4E8B\u60C5\u505A\uFF0C\u662F\u4F60\u719F\u6089\u7684\u5B89\u5168\u611F\u3002", action: "\u7EC3\u4E60\u96BE\u8FC7\u65F6\u5148\u4E0D\u89E3\u51B3\u95EE\u9898\uFF0C\u5148\u5B89\u9759\u5750\u4E00\u4F1A\u513F\u3002" },
    aquarius: { plain: "\u4F60\u9700\u8981\u88AB\u7406\u89E3\uFF0C\u4F46\u66F4\u9700\u8981\u88AB\u5141\u8BB8\u4E0D\u4E00\u6837\u3002", action: "\u7EC3\u4E60\u76F4\u63A5\u8BF4\u51FA\u4F60\u7684\u7279\u522B\uFF0C\u800C\u4E0D\u662F\u7B49\u522B\u4EBA\u731C\u3002" },
    pisces: { plain: "\u4F60\u5438\u6536\u5468\u56F4\u7684\u60C5\u7EEA\u50CF\u6D77\u7EF5\uFF0C\u9700\u8981\u4E00\u4E2A\u6392\u6C34\u7684\u51FA\u53E3\u3002", action: "\u7EC3\u4E60\u7528\u5199\u3001\u753B\u6216\u6563\u6B65\uFF0C\u653E\u6389\u4E0D\u5C5E\u4E8E\u81EA\u5DF1\u7684\u60C5\u7EEA\u3002" }
  };
  var ASCENDANT_READINGS = {
    aries: { plain: "\u4F60\u7ED9\u4EBA\u7684\u7B2C\u4E00\u5370\u8C61\u662F\u76F4\u63A5\u3001\u6709\u52B2\u3001\u4E0D\u592A\u597D\u60F9\u3002", action: "\u7EC3\u4E60\u5728\u5FC5\u8981\u65F6\u5C55\u793A\u67D4\u8F6F\uFF0C\u5B83\u4E0D\u4F1A\u8BA9\u4F60\u53D8\u5F31\u3002" },
    taurus: { plain: "\u4F60\u770B\u8D77\u6765\u7A33\u3001\u53EF\u9760\u3001\u6162\u6761\u65AF\u7406\uFF0C\u8BA9\u4EBA\u60F3\u4F9D\u9760\u3002", action: "\u7EC3\u4E60\u5076\u5C14\u8BA9\u4EBA\u770B\u5230\uFF1A\u4F60\u4E5F\u4F1A\u7D27\u5F20\u3002" },
    gemini: { plain: "\u4F60\u663E\u5F97\u5065\u8C08\u3001\u673A\u7075\uFF0C\u4EC0\u4E48\u8BDD\u9898\u90FD\u63A5\u5F97\u4F4F\u3002", action: "\u7EC3\u4E60\u8BA9\u5BF9\u8BDD\u5076\u5C14\u505C\u5728\u4E25\u8083\u7684\u5730\u65B9\uFF0C\u4E0D\u6025\u7740\u5C94\u5F00\u3002" },
    cancer: { plain: "\u4F60\u7ED9\u4EBA\u6E29\u548C\u3001\u597D\u4EB2\u8FD1\u7684\u611F\u89C9\uFF0C\u50CF\u53EF\u4EE5\u503E\u8BC9\u7684\u5BF9\u8C61\u3002", action: "\u7EC3\u4E60\u5728\u4E0D\u60F3\u542C\u7684\u65F6\u5019\uFF0C\u6E29\u548C\u5730\u8BF4\u300C\u6539\u5929\u804A\u300D\u3002" },
    leo: { plain: "\u4F60\u51FA\u573A\u81EA\u5E26\u5B58\u5728\u611F\uFF0C\u5BB9\u6613\u6210\u4E3A\u76EE\u5149\u7684\u7126\u70B9\u3002", action: "\u7EC3\u4E60\u628A\u821E\u53F0\u5076\u5C14\u8BA9\u7ED9\u522B\u4EBA\uFF0C\u505A\u4E00\u6B21\u9F13\u638C\u7684\u4EBA\u3002" },
    virgo: { plain: "\u4F60\u770B\u8D77\u6765\u5E72\u7EC3\u3001\u7EC6\u81F4\u3001\u4E95\u4E95\u6709\u6761\u3002", action: "\u7EC3\u4E60\u8BA9\u522B\u4EBA\u770B\u5230\u4F60\u624B\u5FD9\u811A\u4E71\u7684\u4E00\u9762\uFF0C\u90A3\u4E5F\u5F88\u53EF\u7231\u3002" },
    libra: { plain: "\u4F60\u4E3E\u6B62\u5F97\u4F53\u3001\u597D\u76F8\u5904\uFF0C\u5BB9\u6613\u7ED9\u4EBA\u7559\u4E0B\u597D\u5370\u8C61\u3002", action: "\u7EC3\u4E60\u4E0D\u6015\u7834\u574F\u6C14\u6C1B\uFF0C\u8BF4\u51FA\u90A3\u4E2A\u4E0D\u540C\u7684\u610F\u89C1\u3002" },
    scorpio: { plain: "\u4F60\u7684\u6C14\u573A\u504F\u51B7\u9759\u795E\u79D8\uFF0C\u8BA9\u4EBA\u89C9\u5F97\u4F60\u6709\u6545\u4E8B\u3002", action: "\u7EC3\u4E60\u5728\u60F3\u9760\u8FD1\u7684\u4EBA\u9762\u524D\uFF0C\u4E3B\u52A8\u9012\u4E00\u4E2A\u53F0\u9636\u3002" },
    sagittarius: { plain: "\u4F60\u663E\u5F97\u5F00\u6717\u3001\u76F4\u7387\uFF0C\u50CF\u603B\u6709\u4E0B\u4E00\u7AD9\u8981\u53BB\u3002", action: "\u7EC3\u4E60\u8BA9\u522B\u4EBA\u770B\u5230\u4F60\u4E5F\u6709\u5B89\u9759\u4E0B\u6765\u7684\u65F6\u5019\u3002" },
    capricorn: { plain: "\u4F60\u7ED9\u4EBA\u6210\u719F\u3001\u9760\u8C31\u7684\u7B2C\u4E00\u5370\u8C61\uFF0C\u50CF\u5929\u751F\u7684\u5927\u4EBA\u3002", action: "\u7EC3\u4E60\u5076\u5C14\u793A\u5F31\uFF0C\u771F\u6B63\u7684\u5173\u7CFB\u4ECE\u9EBB\u70E6\u5F7C\u6B64\u5F00\u59CB\u3002" },
    aquarius: { plain: "\u4F60\u770B\u8D77\u6765\u6709\u70B9\u7279\u522B\u3001\u6709\u70B9\u8DDD\u79BB\uFF0C\u4E0D\u5BB9\u6613\u88AB\u5F52\u7C7B\u3002", action: "\u7EC3\u4E60\u5728\u60F3\u878D\u5165\u65F6\uFF0C\u5148\u7ED9\u4E00\u4E2A\u5FAE\u7B11\u800C\u4E0D\u662F\u89C2\u70B9\u3002" },
    pisces: { plain: "\u4F60\u7ED9\u4EBA\u67D4\u8F6F\u3001\u6E29\u548C\u3001\u6709\u70B9\u68A6\u5E7B\u7684\u611F\u89C9\u3002", action: "\u7EC3\u4E60\u5728\u88AB\u8BEF\u89E3\u6210\u597D\u6B3A\u8D1F\u65F6\uFF0C\u6E05\u695A\u5730\u8BF4\u4E00\u6B21\u300C\u4E0D\u300D\u3002" }
  };
  var ASTROLOGY_MODULE_TITLE = {
    who: "\u6211\u662F\u8C01",
    love: "\u5173\u7CFB\u5982\u4F55\u8FD0\u4F5C",
    career: "\u4E8B\u4E1A\u5982\u4F55\u53D1\u6325",
    strengths: "\u6211\u7684\u4F18\u52BF\u4E0E\u76F2\u70B9",
    week: "\u672C\u5468\u5B87\u5B99\u63D0\u793A"
  };
  function stableAspectsDesc(facts) {
    return facts.aspects.filter((a) => a.stability === "stable").sort((a, b) => {
      var _a, _b;
      return ((_a = b.strength) != null ? _a : 0) - ((_b = a.strength) != null ? _b : 0);
    });
  }
  function aspectRefKey(a) {
    const [first, second] = [a.source, a.target].sort();
    return `aspect:${first}:${a.type}:${second}`;
  }
  function transitRefKey(t) {
    return `transit:${t.transitingBody}:${t.aspect}:${t.natalTarget}`;
  }
  function buildFactReferenceKeys(facts, options = {}) {
    var _a;
    const keys = [];
    for (const placement of facts.planets) {
      if (placement.sign === null) continue;
      keys.push(`planet:${placement.body}:sign`);
      if (placement.retrograde === true) keys.push(`planet:${placement.body}:retrograde`);
    }
    if (facts.angles.ascendant.sign) keys.push("angle:ascendant:sign");
    if (facts.angles.midheaven.sign) keys.push("angle:midheaven:sign");
    for (const house of facts.houses) keys.push(`house:${house.number}`);
    if (facts.extraPoints) {
      for (const id of ["chiron", "northNode", "southNode"]) {
        const pt = facts.extraPoints[id];
        if (pt && pt.sign !== null) {
          keys.push(`point:${id}:sign`);
          if (pt.retrograde === true) keys.push(`point:${id}:retrograde`);
        }
      }
    }
    const rulerKey = (tag, houseNumber) => {
      const house = facts.houses.find((h) => h.number === houseNumber);
      if (!house || house.stability !== "stable") return;
      const rulerMap = {
        aries: "mars",
        scorpio: "mars",
        taurus: "venus",
        libra: "venus",
        gemini: "mercury",
        virgo: "mercury",
        cancer: "moon",
        leo: "sun",
        sagittarius: "jupiter",
        pisces: "jupiter",
        capricorn: "saturn",
        aquarius: "saturn"
      };
      const ruler = rulerMap[house.sign];
      const placement = facts.planets.find((p) => p.body === ruler);
      if (placement == null ? void 0 : placement.sign) keys.push(`ruler:${tag}`);
    };
    if (facts.houses.length > 0) {
      rulerKey("ascendant", 1);
      rulerKey("7", 7);
      rulerKey("10", 10);
    }
    for (const aspect of stableAspectsDesc(facts)) keys.push(aspectRefKey(aspect));
    if (options.analysis) {
      for (const p of options.analysis.patterns) keys.push(p.id);
    }
    for (const ref of (_a = options.transitRefKeys) != null ? _a : []) keys.push(ref);
    return Array.from(new Set(keys));
  }
  function filterAllowedFactReferences(refs, facts, options = {}) {
    const allowed = new Set(buildFactReferenceKeys(facts, options));
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const ref of refs) {
      if (allowed.has(ref) && !seen.has(ref)) {
        seen.add(ref);
        out.push(ref);
      }
    }
    return out;
  }
  function orderModulesByTopic(modules, priority) {
    if (!priority) return modules;
    const idx = modules.findIndex((m) => m.id === priority);
    if (idx <= 0) return modules;
    return [modules[idx], ...modules.slice(0, idx), ...modules.slice(idx + 1)];
  }
  function formatWeekRange(startMs, endMs, timeZone) {
    const dayMonth = (ms) => {
      var _a, _b, _c, _d;
      const parts = new Intl.DateTimeFormat("zh-CN", {
        timeZone,
        month: "numeric",
        day: "numeric"
      }).formatToParts(new Date(ms));
      const month = (_b = (_a = parts.find((p) => p.type === "month")) == null ? void 0 : _a.value) != null ? _b : "";
      const day = (_d = (_c = parts.find((p) => p.type === "day")) == null ? void 0 : _c.value) != null ? _d : "";
      return `${Number(month)} \u6708 ${Number(day)} \u65E5`;
    };
    return `${dayMonth(startMs)} \u2013 ${dayMonth(endMs - 24 * 60 * 60 * 1e3)}`;
  }

  // packages/destiny-engine/src/astrology/chart-analysis.ts
  var SIGN_MODE = {
    aries: "cardinal",
    cancer: "cardinal",
    libra: "cardinal",
    capricorn: "cardinal",
    taurus: "fixed",
    leo: "fixed",
    scorpio: "fixed",
    aquarius: "fixed",
    gemini: "mutable",
    virgo: "mutable",
    sagittarius: "mutable",
    pisces: "mutable"
  };
  var PLANET_ORDER = [
    "sun",
    "moon",
    "mercury",
    "venus",
    "mars",
    "jupiter",
    "saturn",
    "uranus",
    "neptune",
    "pluto"
  ];
  var PERSONAL_PLANETS = /* @__PURE__ */ new Set(["sun", "moon", "mercury", "venus", "mars"]);
  var CLASSICAL_BODIES = /* @__PURE__ */ new Set(["sun", "moon", "mercury", "venus", "mars", "jupiter", "saturn"]);
  var ELEMENT_WEIGHTS = {
    sun: 2,
    moon: 2,
    ascendant: 2,
    mercury: 1.5,
    venus: 1.5,
    mars: 1.5,
    jupiter: 1,
    saturn: 1,
    uranus: 0.5,
    neptune: 0.5,
    pluto: 0.5
  };
  var CLASSICAL_RULER = {
    aries: "mars",
    scorpio: "mars",
    taurus: "venus",
    libra: "venus",
    gemini: "mercury",
    virgo: "mercury",
    cancer: "moon",
    leo: "sun",
    sagittarius: "jupiter",
    pisces: "jupiter",
    capricorn: "saturn",
    aquarius: "saturn"
  };
  var MODERN_CO_RULER = {
    scorpio: "pluto",
    aquarius: "uranus",
    pisces: "neptune"
  };
  var DOMICILE = {
    sun: ["leo"],
    moon: ["cancer"],
    mercury: ["gemini", "virgo"],
    venus: ["taurus", "libra"],
    mars: ["aries", "scorpio"],
    jupiter: ["sagittarius", "pisces"],
    saturn: ["capricorn", "aquarius"],
    uranus: [],
    neptune: [],
    pluto: []
  };
  var EXALTATION = {
    sun: "aries",
    moon: "taurus",
    mercury: "virgo",
    venus: "pisces",
    mars: "capricorn",
    jupiter: "cancer",
    saturn: "libra"
  };
  var ZODIAC_SEQUENCE = [
    "aries",
    "taurus",
    "gemini",
    "cancer",
    "leo",
    "virgo",
    "libra",
    "scorpio",
    "sagittarius",
    "capricorn",
    "aquarius",
    "pisces"
  ];
  function oppositeSign(sign) {
    return ZODIAC_SEQUENCE[(ZODIAC_SEQUENCE.indexOf(sign) + 6) % 12];
  }
  function computeDignity(body, sign) {
    if (!sign || !CLASSICAL_BODIES.has(body)) return null;
    if (DOMICILE[body].includes(sign)) return "domicile";
    if (EXALTATION[body] === sign) return "exaltation";
    if (DOMICILE[body].includes(oppositeSign(sign))) return "detriment";
    if (EXALTATION[body] && oppositeSign(EXALTATION[body]) === sign) return "fall";
    return null;
  }
  function sortMembers(members) {
    const set = new Set(members);
    return PLANET_ORDER.filter((b) => set.has(b));
  }
  function analyzeChartFacts(facts) {
    var _a, _b, _c;
    const elements = { fire: 0, earth: 0, air: 0, water: 0 };
    const modes = { cardinal: 0, fixed: 0, mutable: 0 };
    for (const planet of facts.planets) {
      if (!planet.sign) continue;
      const weight = ELEMENT_WEIGHTS[planet.body];
      elements[SIGN_ELEMENT[planet.sign]] += weight;
      modes[SIGN_MODE[planet.sign]] += weight;
    }
    if (facts.angles.ascendant.sign) {
      const ascSign2 = facts.angles.ascendant.sign;
      elements[SIGN_ELEMENT[ascSign2]] += ELEMENT_WEIGHTS.ascendant;
      modes[SIGN_MODE[ascSign2]] += ELEMENT_WEIGHTS.ascendant;
    }
    const elementTotal = elements.fire + elements.earth + elements.air + elements.water;
    const modeTotal = modes.cardinal + modes.fixed + modes.mutable;
    const elementPercents = {
      fire: elementTotal > 0 ? elements.fire / elementTotal : 0,
      earth: elementTotal > 0 ? elements.earth / elementTotal : 0,
      air: elementTotal > 0 ? elements.air / elementTotal : 0,
      water: elementTotal > 0 ? elements.water / elementTotal : 0
    };
    const modePercents = {
      cardinal: modeTotal > 0 ? modes.cardinal / modeTotal : 0,
      fixed: modeTotal > 0 ? modes.fixed / modeTotal : 0,
      mutable: modeTotal > 0 ? modes.mutable / modeTotal : 0
    };
    const pickDominant = (weights, order) => {
      let best = null;
      let bestVal = 0;
      for (const key of order) {
        if (weights[key] > bestVal) {
          bestVal = weights[key];
          best = key;
        }
      }
      return best;
    };
    const dominantElement = pickDominant(elementPercents, ["fire", "earth", "air", "water"]);
    const dominantMode = pickDominant(modePercents, ["cardinal", "fixed", "mutable"]);
    const sun = facts.planets.find((p) => p.body === "sun");
    const moon = facts.planets.find((p) => p.body === "moon");
    const ascSign = facts.angles.ascendant.sign;
    const missingElements = sun.sign && moon.sign && ascSign ? ["fire", "earth", "air", "water"].filter((el) => elementPercents[el] < 0.05) : [];
    const dominantMismatch = Boolean(
      dominantElement && sun.sign && moon.sign && dominantElement !== SIGN_ELEMENT[sun.sign] && dominantElement !== SIGN_ELEMENT[moon.sign]
    );
    const dignities = [];
    for (const body of PLANET_ORDER) {
      const planet = facts.planets.find((p) => p.body === body);
      const dignity = computeDignity(body, (_a = planet == null ? void 0 : planet.sign) != null ? _a : null);
      if (dignity && (planet == null ? void 0 : planet.sign)) {
        dignities.push({
          body,
          dignity,
          sign: planet.sign,
          plainNoteKey: `dignity:${body}:${dignity}`
        });
      }
    }
    const stableHouseSign = (houseNumber) => {
      const house = facts.houses.find((h) => h.number === houseNumber);
      if (!house || house.stability !== "stable") return null;
      return house.sign;
    };
    const rulerItem = (houseNumber, cuspSign) => {
      var _a2, _b2, _c2;
      const ruler = CLASSICAL_RULER[cuspSign];
      const rulerPlacement = facts.planets.find((p) => p.body === ruler);
      return {
        house: houseNumber,
        cuspSign,
        ruler,
        sign: (_a2 = rulerPlacement == null ? void 0 : rulerPlacement.sign) != null ? _a2 : null,
        placementHouse: (_b2 = rulerPlacement == null ? void 0 : rulerPlacement.house) != null ? _b2 : null,
        modernCoRuler: (_c2 = MODERN_CO_RULER[cuspSign]) != null ? _c2 : null
      };
    };
    const houseRulers = [];
    if (facts.houses.length > 0) {
      for (let n = 1; n <= 12; n += 1) {
        const cuspSign = stableHouseSign(n);
        if (cuspSign) houseRulers.push(rulerItem(n, cuspSign));
      }
    }
    const chartRuler = (_b = houseRulers.find((r) => r.house === 1)) != null ? _b : null;
    const pool = facts.planets.filter((p) => p.sign !== null && p.stability === "stable").map((p) => p.body);
    const signOf = (body) => {
      var _a2, _b2;
      return (_b2 = (_a2 = facts.planets.find((p) => p.body === body)) == null ? void 0 : _a2.sign) != null ? _b2 : null;
    };
    const houseOf = (body) => {
      var _a2, _b2;
      return (_b2 = (_a2 = facts.planets.find((p) => p.body === body)) == null ? void 0 : _a2.house) != null ? _b2 : null;
    };
    const edgeSet = (type) => {
      const set = /* @__PURE__ */ new Set();
      for (const a of facts.aspects) {
        if (a.type !== type || a.stability !== "stable") continue;
        const s = facts.planets.find((p) => p.body === a.source);
        const t = facts.planets.find((p) => p.body === a.target);
        if (!(s == null ? void 0 : s.sign) || !(t == null ? void 0 : t.sign)) continue;
        set.add([a.source, a.target].sort().join("|"));
      }
      return set;
    };
    const trineEdges = edgeSet("trine");
    const squareEdges = edgeSet("square");
    const oppositionEdges = edgeSet("opposition");
    const hasEdge = (set, a, b) => set.has([a, b].sort().join("|"));
    const hasPersonal = (members) => members.some((m) => PERSONAL_PLANETS.has(m));
    const patterns = [];
    const grandCrosses = [];
    const combinations = (items, size) => {
      const result = [];
      const walk = (start, current) => {
        if (current.length === size) {
          result.push(current.slice());
          return;
        }
        for (let i = start; i < items.length; i += 1) {
          current.push(items[i]);
          walk(i + 1, current);
          current.pop();
        }
      };
      walk(0, []);
      return result;
    };
    for (const combo of combinations(pool, 4)) {
      if (!hasPersonal(combo)) continue;
      const [a, b, c, d] = combo;
      const pairings = [
        [
          [a, b],
          [c, d]
        ],
        [
          [a, c],
          [b, d]
        ],
        [
          [a, d],
          [b, c]
        ]
      ];
      const valid = pairings.some(([[p1, p2], [q1, q2]]) => {
        return hasEdge(oppositionEdges, p1, p2) && hasEdge(oppositionEdges, q1, q2) && hasEdge(squareEdges, p1, q1) && hasEdge(squareEdges, p1, q2) && hasEdge(squareEdges, p2, q1) && hasEdge(squareEdges, p2, q2);
      });
      if (!valid) continue;
      const mode = SIGN_MODE[signOf(combo[0])];
      if (!combo.every((m) => SIGN_MODE[signOf(m)] === mode)) continue;
      const members = sortMembers(combo);
      const suffix = members.slice().sort().join("-");
      grandCrosses.push({
        id: `pattern:grand-cross:${mode}:${suffix}`,
        kind: "grandCross",
        mode,
        members
      });
    }
    patterns.push(...grandCrosses);
    const tSquareById = /* @__PURE__ */ new Map();
    for (let i = 0; i < pool.length; i += 1) {
      for (let j = i + 1; j < pool.length; j += 1) {
        const a = pool[i];
        const b = pool[j];
        if (!hasEdge(oppositionEdges, a, b)) continue;
        for (let k = 0; k < pool.length; k += 1) {
          if (k === i || k === j) continue;
          const c = pool[k];
          if (!hasEdge(squareEdges, a, c) || !hasEdge(squareEdges, b, c)) continue;
          const members = sortMembers([a, b, c]);
          if (!hasPersonal(members)) continue;
          const mode = SIGN_MODE[signOf(a)];
          if (!members.every((m) => SIGN_MODE[signOf(m)] === mode)) continue;
          const suffix = members.slice().sort().join("-");
          const id = `pattern:t-square:${mode}:${suffix}`;
          if (!tSquareById.has(id)) {
            tSquareById.set(id, { id, kind: "tSquare", mode, members });
          }
        }
      }
    }
    const suppressed = /* @__PURE__ */ new Set();
    for (const t of tSquareById.values()) {
      if (grandCrosses.some((gc) => t.members.every((m) => gc.members.includes(m)))) {
        suppressed.add(t.id);
      }
    }
    for (const t of tSquareById.values()) {
      if (!suppressed.has(t.id)) patterns.push(t);
    }
    for (const combo of combinations(pool, 3)) {
      if (!hasPersonal(combo)) continue;
      const [a, b, c] = combo;
      if (!hasEdge(trineEdges, a, b) || !hasEdge(trineEdges, b, c) || !hasEdge(trineEdges, a, c)) continue;
      const element = SIGN_ELEMENT[signOf(a)];
      if (!combo.every((m) => SIGN_ELEMENT[signOf(m)] === element)) continue;
      const members = sortMembers(combo);
      const suffix = members.slice().sort().join("-");
      patterns.push({
        id: `pattern:grand-trine:${element}:${suffix}`,
        kind: "grandTrine",
        element,
        members
      });
    }
    const bySign = /* @__PURE__ */ new Map();
    for (const body of pool) {
      const sign = signOf(body);
      const list = (_c = bySign.get(sign)) != null ? _c : [];
      list.push(body);
      bySign.set(sign, list);
    }
    for (const [sign, group] of bySign) {
      if (group.length < 3 || !hasPersonal(group)) continue;
      const members = sortMembers(group);
      const houses = members.map((m) => houseOf(m));
      const unanimous = houses[0] !== null && houses.every((h) => h !== null && h === houses[0]) ? houses[0] : null;
      const suffix = members.slice().sort().join("-");
      patterns.push({
        id: `pattern:stellium:${sign}:${suffix}`,
        kind: "stellium",
        sign,
        house: unanimous,
        members
      });
    }
    const kindRank = { grandCross: 0, tSquare: 1, grandTrine: 2, stellium: 3 };
    patterns.sort((a, b) => kindRank[a.kind] - kindRank[b.kind] || a.id.localeCompare(b.id));
    return {
      elements,
      elementPercents,
      modes,
      modePercents,
      dominantElement,
      dominantMode,
      missingElements,
      dominantMismatch,
      dignities,
      chartRuler,
      houseRulers,
      patterns
    };
  }

  // packages/destiny-engine/src/astrology/timezone.ts
  var FORMATTER_CACHE = /* @__PURE__ */ new Map();
  function formatterFor(timeZone) {
    let formatter = FORMATTER_CACHE.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour12: false,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      });
      FORMATTER_CACHE.set(timeZone, formatter);
    }
    return formatter;
  }
  function wallClockAt(timeZone, instant) {
    const parts = formatterFor(timeZone).formatToParts(instant);
    const get = (type) => {
      var _a, _b;
      return Number((_b = (_a = parts.find((p) => p.type === type)) == null ? void 0 : _a.value) != null ? _b : 0);
    };
    return {
      year: get("year"),
      // 个别运行时的 hour12:false 仍会返回 24 表示午夜
      hour: get("hour") % 24,
      month: get("month"),
      day: get("day"),
      minute: get("minute"),
      second: get("second")
    };
  }
  function utcOffsetMinutesAt(timeZone, instant) {
    const wall = wallClockAt(timeZone, instant);
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
    return Math.round((asUtc - (instant.getTime() - instant.getMilliseconds())) / 6e4);
  }
  function wallClockAsUtcMs(wall) {
    return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
  }
  function resolveLocalWallTime(wall, timeZone, options) {
    const wallMs = wallClockAsUtcMs(wall);
    const candidateOffsets = /* @__PURE__ */ new Set([
      utcOffsetMinutesAt(timeZone, new Date(wallMs)),
      utcOffsetMinutesAt(timeZone, new Date(wallMs - 864e5)),
      utcOffsetMinutesAt(timeZone, new Date(wallMs + 864e5))
    ]);
    const solutions = [...candidateOffsets].map((offsetMinutes) => ({ offsetMinutes, utcMs: wallMs - offsetMinutes * 6e4 })).filter((s) => utcOffsetMinutesAt(timeZone, new Date(s.utcMs)) === s.offsetMinutes).sort((a, b) => a.utcMs - b.utcMs);
    if (solutions.length === 0) {
      const beforeMs = utcOffsetMinutesAt(timeZone, new Date(wallMs - 864e5)) * 6e4;
      const utcMs = wallMs - beforeMs;
      return {
        utcMs,
        offsetMinutes: utcOffsetMinutesAt(timeZone, new Date(utcMs)),
        ambiguous: false,
        nonexistent: true
      };
    }
    if (solutions.length === 1) {
      return { ...solutions[0], ambiguous: false, nonexistent: false };
    }
    const preferred = options == null ? void 0 : options.preferredOffsetMinutes;
    const byPreferred = preferred !== null && preferred !== void 0 ? solutions.find((s) => s.offsetMinutes === preferred) : void 0;
    const chosen = byPreferred != null ? byPreferred : (options == null ? void 0 : options.disambiguation) === "second" ? solutions[solutions.length - 1] : solutions[0];
    return { ...chosen, ambiguous: true, nonexistent: false };
  }
  function parseLocalWallClock(iso) {
    const match = /^(-?\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
    if (!match) {
      throw new Error(`\u672C\u5730\u65F6\u523B\u683C\u5F0F\u975E\u6CD5\uFF1A${iso}`);
    }
    return {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: Number(match[4]),
      minute: Number(match[5])
    };
  }

  // packages/destiny-engine/src/astrology/transit-selection.ts
  var MAX_DISPLAY_TRANSITS = 5;
  var SLOW_BODIES = /* @__PURE__ */ new Set(["jupiter", "saturn", "uranus", "neptune", "pluto"]);
  function compareSelected(a, b) {
    if (Math.abs(a.orb - b.orb) <= 0.3) {
      const aSlow = SLOW_BODIES.has(a.fact.transitingBody);
      const bSlow = SLOW_BODIES.has(b.fact.transitingBody);
      if (aSlow !== bSlow) return aSlow ? -1 : 1;
      const aMoon = a.fact.transitingBody === "moon";
      const bMoon = b.fact.transitingBody === "moon";
      if (aMoon !== bMoon) return aMoon ? 1 : -1;
    }
    if (a.orb !== b.orb) return a.orb - b.orb;
    return a.refKey < b.refKey ? -1 : a.refKey > b.refKey ? 1 : 0;
  }
  function dedupeAndSort(facts) {
    const deduped = /* @__PURE__ */ new Map();
    for (const fact of facts.transits) {
      const refKey = transitRefKey(fact);
      const existing = deduped.get(refKey);
      if (!existing || fact.minOrb < existing.orb) {
        deduped.set(refKey, { refKey, fact, orb: fact.minOrb });
      }
    }
    return [...deduped.values()].sort(compareSelected);
  }
  function selectDisplayTransits(facts) {
    const sorted = dedupeAndSort(facts);
    const nonMoon = sorted.filter((s) => s.fact.transitingBody !== "moon");
    const moon = sorted.filter((s) => s.fact.transitingBody === "moon");
    if (moon.length === 0) {
      return nonMoon.slice(0, MAX_DISPLAY_TRANSITS).sort(compareSelected);
    }
    const merged = [...nonMoon.slice(0, MAX_DISPLAY_TRANSITS - 1), moon[0]];
    return merged.sort(compareSelected);
  }

  // packages/destiny-engine/src/astrology/dictionaries/house-rulers.ts
  var SELF_DOMAIN = {
    1: "\u81EA\u6211\u5448\u73B0\u4E0E\u5916\u5728\u8282\u594F",
    2: "\u6536\u5165\u65B9\u5F0F\u4E0E\u4E2A\u4EBA\u4EF7\u503C\u611F",
    3: "\u5B66\u4E60\u8868\u8FBE\u4E0E\u65E5\u5E38\u4EA4\u6D41",
    4: "\u5BB6\u5EAD\u6839\u57FA\u4E0E\u5185\u5728\u5B89\u5168\u611F",
    5: "\u521B\u9020\u8868\u8FBE\u4E0E\u5174\u8DA3\u7231\u597D",
    6: "\u65E5\u5E38\u79E9\u5E8F\u4E0E\u8EAB\u4F53\u8282\u5F8B",
    7: "\u4E00\u5BF9\u4E00\u5173\u7CFB\u4E0E\u534F\u4F5C\u4E92\u52A8",
    8: "\u6DF1\u5EA6\u4FE1\u4EFB\u4E0E\u8D44\u6E90\u5171\u4EAB",
    9: "\u8FDC\u65B9\u89C6\u91CE\u4E0E\u4FE1\u5FF5\u4F53\u7CFB",
    10: "\u793E\u4F1A\u89D2\u8272\u4E0E\u957F\u671F\u6210\u5C31",
    11: "\u793E\u7FA4\u8FDE\u63A5\u4E0E\u672A\u6765\u613F\u666F",
    12: "\u5185\u5728\u72EC\u5904\u4E0E\u6F5C\u610F\u8BC6\u4E16\u754C"
  };
  var RELATION_DOMAIN = {
    1: "\u4F60\u81EA\u8EAB\u7684\u59FF\u6001\u4E0E\u76F8\u5904\u7B2C\u4E00\u5370\u8C61",
    2: "\u76F8\u5904\u91CC\u7684\u5B89\u5168\u611F\u4E0E\u4EF7\u503C\u8BA4\u540C",
    3: "\u65E5\u5E38\u804A\u5929\u4E0E\u5F7C\u6B64\u7406\u89E3\u7684\u65B9\u5F0F",
    4: "\u5BB6\u5EAD\u6C1B\u56F4\u4E0E\u79C1\u4E0B\u76F8\u5904\u7684\u6E29\u5EA6",
    5: "\u604B\u7231\u91CC\u7684\u6D6A\u6F2B\u611F\u4E0E\u5171\u540C\u73A9\u4E50",
    6: "\u76F8\u5904\u7EC6\u8282\u4E0E\u65E5\u5E38\u4E92\u76F8\u7167\u987E",
    7: "\u5173\u7CFB\u672C\u8EAB\u7684\u5BF9\u7B49\u627F\u8BFA\u4E0E\u56DE\u5E94",
    8: "\u4EB2\u5BC6\u4FE1\u4EFB\u4E0E\u6DF1\u5C42\u6B21\u7684\u60C5\u611F\u4EA4\u878D",
    9: "\u4E09\u89C2\u78E8\u5408\u4E0E\u4E00\u8D77\u770B\u4E16\u754C\u7684\u7ECF\u5386",
    10: "\u5173\u7CFB\u5728\u5916\u754C\u773C\u4E2D\u7684\u6A21\u6837\u4E0E\u540D\u5206",
    11: "\u50CF\u670B\u53CB\u4E00\u6837\u7684\u9ED8\u5951\u4E0E\u5171\u540C\u5708\u5B50",
    12: "\u90A3\u4E9B\u6CA1\u8BF4\u51FA\u53E3\u7684\u5FC3\u75BC\u4E0E\u6F5C\u610F\u8BC6\u6295\u5C04"
  };
  var CAREER_DOMAIN = {
    1: "\u4E2A\u4EBA\u54C1\u724C\u4E0E\u4E13\u4E1A\u5F62\u8C61\u7684\u76F4\u63A5\u8F93\u51FA",
    2: "\u85AA\u8D44\u56DE\u62A5\u4E0E\u53EF\u53D8\u73B0\u7684\u4E13\u4E1A\u6280\u80FD",
    3: "\u5185\u5BB9\u8F93\u51FA\u3001\u8C08\u5224\u4E0E\u4FE1\u606F\u6574\u5408\u80FD\u529B",
    4: "\u5185\u90E8\u6839\u57FA\u3001\u56E2\u961F\u5F52\u5C5E\u6216\u5BB6\u65CF\u8D44\u6E90",
    5: "\u4F5C\u54C1\u521B\u610F\u4E0E\u4E2A\u4EBA\u98CE\u683C\u7684\u8FA8\u8BC6\u5EA6",
    6: "\u6D41\u7A0B\u6253\u78E8\u3001\u4E13\u4E1A\u6267\u884C\u4E0E\u670D\u52A1\u7EC6\u8282",
    7: "\u5BA2\u6237\u5408\u4F5C\u3001\u5546\u52A1\u5951\u7EA6\u4E0E\u5916\u90E8\u8054\u76DF",
    8: "\u8D44\u6E90\u6574\u5408\u3001\u5371\u673A\u5904\u7406\u4E0E\u6DF1\u5EA6\u7814\u7A76",
    9: "\u8DE8\u754C\u89C6\u91CE\u3001\u4E13\u4E1A\u6DF1\u9020\u4E0E\u7406\u5FF5\u4F20\u64AD",
    10: "\u884C\u4E1A\u4F4D\u7F6E\u3001\u6743\u8D23\u62C5\u5F53\u4E0E\u793E\u4F1A\u8BA4\u53EF",
    11: "\u5E73\u53F0\u8D44\u6E90\u3001\u56E2\u961F\u5F71\u54CD\u529B\u4E0E\u957F\u671F\u5E03\u5C40",
    12: "\u5E55\u540E\u7EDF\u7B79\u3001\u72EC\u7ACB\u94BB\u7814\u4E0E\u9690\u6027\u79EF\u7D2F"
  };
  var SELF_TAIL = {
    1: "\u4F60\u5F88\u6E05\u695A\u81EA\u5DF1\u8981\u4EC0\u4E48\uFF0C\u5148\u7167\u987E\u597D\u81EA\u5DF1\u7684\u65B9\u5411\u518D\u987E\u53CA\u5468\u56F4\u4F1A\u66F4\u987A\u3002",
    2: "\u628A\u65F6\u95F4\u548C\u529B\u6C14\u82B1\u5728\u80FD\u6C89\u6DC0\u4EF7\u503C\u7684\u4E8B\u4E0A\uFF0C\u4F60\u7684\u5E95\u6C14\u4F1A\u8D8A\u6765\u8D8A\u8DB3\u3002",
    3: "\u591A\u8868\u8FBE\u3001\u591A\u63D0\u95EE\uFF0C\u4F60\u7684\u52A8\u529B\u4F1A\u5728\u5177\u4F53\u7684\u4FE1\u606F\u4EA4\u6362\u91CC\u88AB\u70B9\u4EAE\u3002",
    4: "\u5148\u628A\u4F4F\u5904\u548C\u5185\u5FC3\u5B89\u987F\u597D\uFF0C\u5916\u9762\u7684\u4E8B\u60C5\u53CD\u800C\u66F4\u5BB9\u6613\u63A8\u8FDB\u3002",
    5: "\u505A\u771F\u6B63\u8BA9\u4F60\u773C\u775B\u53D1\u4EAE\u7684\u4E8B\uFF0C\u521B\u9020\u529B\u5F80\u5F80\u6BD4\u786C\u6491\u66F4\u6709\u6548\u7387\u3002",
    6: "\u89C4\u5F8B\u4F5C\u606F\u548C\u628A\u5C0F\u4E8B\u505A\u624E\u5B9E\uFF0C\u662F\u4F60\u6062\u590D\u638C\u63A7\u611F\u7684\u5FEB\u6377\u65B9\u5F0F\u3002",
    7: "\u4F60\u7684\u65B9\u5411\u611F\u5E38\u5728\u4E0E\u4EBA\u78B0\u649E\u540E\u53D8\u6E05\u6670\uFF0C\u627E\u4E00\u4E2A\u9760\u8C31\u7684\u642D\u6863\u5F88\u91CD\u8981\u3002",
    8: "\u4F60\u9002\u5408\u94BB\u7814\u6709\u6DF1\u5EA6\u3001\u9700\u8981\u957F\u671F\u6295\u5165\u7684\u9886\u57DF\uFF0C\u4E0D\u5FC5\u6025\u7740\u5411\u5916\u8BC1\u660E\u3002",
    9: "\u7ED9\u81EA\u5DF1\u8BBE\u5B9A\u66F4\u5927\u7684\u5750\u6807\u7CFB\uFF0C\u65C5\u884C\u3001\u9605\u8BFB\u6216\u8FDB\u4FEE\u90FD\u80FD\u5E2E\u4F60\u5145\u7535\u3002",
    10: "\u4F60\u6E34\u671B\u505A\u51FA\u770B\u5F97\u89C1\u7684\u7ED3\u679C\uFF0C\u628A\u76EE\u6807\u62C6\u6210\u9636\u6BB5\u91CC\u7A0B\u7891\u4F1A\u66F4\u8E0F\u5B9E\u3002",
    11: "\u627E\u5230\u540C\u9891\u7684\u5708\u5B50\u4E00\u8D77\u505A\u4E8B\uFF0C\u4F1A\u6BD4\u5355\u6253\u72EC\u6597\u66F4\u5FEB\u8FDB\u5165\u72B6\u6001\u3002",
    12: "\u4F60\u9700\u8981\u4E0D\u88AB\u6253\u6270\u7684\u7559\u767D\u671F\uFF0C\u5F88\u591A\u7B54\u6848\u662F\u5728\u5B89\u9759\u91CC\u957F\u51FA\u6765\u7684\u3002"
  };
  var RELATION_TAIL = {
    1: "\u4F60\u5F88\u5BB9\u6613\u628A\u81EA\u5DF1\u7684\u72B6\u6001\u6295\u5C04\u5230\u5173\u7CFB\u91CC\uFF0C\u5148\u7A33\u4F4F\u81EA\u5DF1\u5C31\u5F88\u597D\u76F8\u5904\u3002",
    2: "\u5BF9\u65B9\u662F\u5426\u8BA9\u4F60\u611F\u5230\u88AB\u91CD\u89C6\uFF0C\u5F80\u5F80\u6BD4\u751C\u8A00\u871C\u8BED\u66F4\u5F71\u54CD\u4F60\u7684\u6295\u5165\u5EA6\u3002",
    3: "\u804A\u5F97\u6765\u5BF9\u4F60\u662F\u5173\u7CFB\u7684\u521A\u9700\uFF0C\u8BEF\u4F1A\u51FA\u73B0\u65F6\u628A\u8BDD\u8BF4\u5F00\u6BD4\u51B7\u5904\u7406\u6709\u6548\u3002",
    4: "\u4F60\u5728\u4E4E\u80FD\u4E0D\u80FD\u5728\u5BF9\u65B9\u9762\u524D\u5378\u4E0B\u9632\u5907\uFF0C\u719F\u6089\u7684\u5BB6\u5E38\u611F\u6700\u6253\u52A8\u4F60\u3002",
    5: "\u5173\u7CFB\u91CC\u9700\u8981\u4E00\u70B9\u5FC3\u52A8\u548C\u65B0\u9C9C\u611F\uFF0C\u4E00\u8D77\u505A\u70B9\u597D\u73A9\u7684\u4E8B\u80FD\u5FEB\u901F\u56DE\u6E29\u3002",
    6: "\u4F60\u5728\u610F\u5BF9\u65B9\u6709\u6CA1\u6709\u843D\u5B9E\u5230\u5C0F\u4E8B\u91CC\u7684\u5173\u5FC3\uFF0C\u4E00\u8D77\u628A\u751F\u6D3B\u7406\u987A\u5F88\u52A0\u5206\u3002",
    7: "\u4F60\u91CD\u627F\u8BFA\u4E5F\u770B\u91CD\u56DE\u5E94\uFF0C\u628A\u671F\u5F85\u8BF4\u51FA\u53E3\u6BD4\u7B49\u5BF9\u65B9\u731C\u66F4\u7701\u529B\u6C14\u3002",
    8: "\u4F60\u4E00\u65E6\u4FE1\u4EFB\u5C31\u4F1A\u4EA4\u5F97\u5F88\u6DF1\uFF0C\u7EC3\u4E60\u7ED9\u5F7C\u6B64\u7559\u4E00\u70B9\u5404\u81EA\u7684\u8FB9\u754C\u3002",
    9: "\u4E00\u8D77\u770B\u5C55\u3001\u8FDC\u884C\u6216\u8BA8\u8BBA\u89C2\u5FF5\uFF0C\u7CBE\u795E\u4E0A\u7684\u540C\u9891\u8BA9\u4F60\u66F4\u6709\u4EB2\u8FD1\u611F\u3002",
    10: "\u4F60\u5E0C\u671B\u8FD9\u6BB5\u5173\u7CFB\u62FF\u5F97\u51FA\u624B\u4E5F\u88AB\u795D\u798F\uFF0C\u522B\u5FD8\u4E86\u79C1\u4E0B\u591A\u7167\u987E\u611F\u53D7\u672C\u8EAB\u3002",
    11: "\u50CF\u670B\u53CB\u90A3\u6837\u8F7B\u677E\u76F8\u5904\u662F\u4F60\u7684\u8212\u9002\u533A\uFF0C\u522B\u56E0\u4E3A\u719F\u6089\u5C31\u7701\u7565\u4E86\u6D6A\u6F2B\u3002",
    12: "\u4F60\u5BB9\u6613\u66FF\u5BF9\u65B9\u627E\u7406\u7531\u3001\u628A\u59D4\u5C48\u85CF\u8D77\u6765\uFF0C\u7EC3\u4E60\u628A\u4E0D\u6EE1\u63D0\u524D\u8BF4\u4E00\u70B9\u70B9\u3002"
  };
  var CAREER_TAIL = {
    1: "\u4F60\u9002\u5408\u51B2\u5728\u524D\u9762\u6311\u5934\u505A\u4E8B\uFF0C\u4E2A\u4EBA\u8FA8\u8BC6\u5EA6\u5C31\u662F\u4F60\u7684\u804C\u4E1A\u540D\u7247\u3002",
    2: "\u628A\u4E00\u9879\u6838\u5FC3\u6280\u80FD\u7EC3\u5230\u53EF\u5B9A\u4EF7\uFF0C\u4F60\u7684\u804C\u4E1A\u56DE\u62A5\u4F1A\u66F4\u76F4\u63A5\u53EF\u89C1\u3002",
    3: "\u5199\u4F5C\u3001\u8BB2\u89E3\u3001\u7B56\u5212\u6216\u8DE8\u56E2\u961F\u6C9F\u901A\uFF0C\u662F\u4F60\u5BB9\u6613\u88AB\u770B\u89C1\u7684\u80FD\u529B\u70B9\u3002",
    4: "\u7A33\u56FA\u7684\u540E\u65B9\u4E0E\u5927\u672C\u8425\u80FD\u7ED9\u4F60\u5E95\u6C14\uFF0C\u505A\u5185\u52E4\u7EDF\u7B79\u6216\u6DF1\u8015\u672C\u5730\u90FD\u6709\u53D1\u6325\u3002",
    5: "\u4F60\u7684\u804C\u4E1A\u6210\u5C31\u611F\u79BB\u4E0D\u5F00\u4F5C\u54C1\u548C\u521B\u610F\uFF0C\u7ED9\u60F3\u6CD5\u7559\u51FA\u88AB\u5C55\u793A\u7684\u821E\u53F0\u3002",
    6: "\u4F60\u64C5\u957F\u628A\u7C97\u7CD9\u7684\u6D41\u7A0B\u7406\u987A\uFF0C\u7EC6\u8282\u63A7\u548C\u4E13\u4E1A\u5EA6\u662F\u4F60\u7684\u62A4\u57CE\u6CB3\u3002",
    7: "\u627E\u5BF9\u5BA2\u6237\u3001\u4F19\u4F34\u6216\u5E73\u53F0\uFF0C\u501F\u52A9\u5951\u7EA6\u4E0E\u534F\u4F5C\u80FD\u653E\u5927\u4F60\u7684\u4E13\u4E1A\u4EF7\u503C\u3002",
    8: "\u91D1\u878D\u98CE\u63A7\u3001\u5FC3\u7406\u6D1E\u5BDF\u6216\u6DF1\u5EA6\u8C03\u7814\u8FD9\u7C7B\u9700\u8981\u7A7F\u900F\u529B\u7684\u65B9\u5411\u9002\u5408\u4F60\u3002",
    9: "\u6559\u80B2\u3001\u51FA\u7248\u3001\u51FA\u6D77\u6216\u8DE8\u6587\u5316\u4E8B\u52A1\u5BB9\u6613\u6253\u5F00\u4F60\u7684\u804C\u4E1A\u683C\u5C40\u3002",
    10: "\u4F60\u5F88\u6709\u625B\u4E8B\u548C\u5E26\u961F\u7684\u6F5C\u529B\uFF0C\u9002\u5408\u5F80\u6743\u8D23\u6E05\u6670\u7684\u7BA1\u7406\u6216\u4E13\u5BB6\u5C97\u8D70\u3002",
    11: "\u5728\u5927\u5E73\u53F0\u3001\u793E\u7FA4\u8FD0\u8425\u6216\u9762\u5411\u672A\u6765\u7684\u9879\u76EE\u91CC\uFF0C\u4F60\u66F4\u5BB9\u6613\u501F\u529B\u8D77\u98DE\u3002",
    12: "\u5E55\u540E\u7B56\u5212\u3001\u7814\u7A76\u652F\u6301\u6216\u72EC\u7ACB\u5DE5\u4F5C\u5BA4\u8FD9\u7C7B\u5B89\u9759\u6DF1\u8015\u7684\u5F62\u6001\u66F4\u9002\u5408\u4F60\u3002"
  };
  function buildSelfRulerCopy(ruler, placementHouse, signCn) {
    const star = PLANET_CN[ruler];
    if (!placementHouse || placementHouse < 1 || placementHouse > 12) {
      return {
        shortLabel: "\u547D\u4E3B\u661F\u843D\u5BAB\u5F85\u5B9A",
        text: `${star}\u662F\u4F60\u7684\u547D\u4E3B\u661F\uFF0C\u73B0\u9636\u6BB5\u5148\u4E0D\u6309\u5355\u4E00\u5BAB\u4F4D\u6846\u5B9A\u5B83\u7684\u7528\u529B\u65B9\u5411\uFF0C\u53EF\u4EE5\u5148\u4ECE\u5B83${signCn ? `\u843D\u5728${signCn}\u7684\u6C14\u8D28` : "\u65E5\u5E38\u7684\u8868\u8FBE\u4E60\u60EF"}\u91CC\u89C2\u5BDF\u81EA\u6211\u9A71\u52A8\u529B\u3002`
      };
    }
    return {
      shortLabel: `\u547D\u4E3B\u661F\u843D\u7B2C ${placementHouse} \u5BAB`,
      text: `\u547D\u4E3B\u661F${star}\u843D\u5165\u7B2C ${placementHouse} \u5BAB\uFF0C\u4F60\u7684\u81EA\u6211\u9A71\u52A8\u529B\u96C6\u4E2D\u6295\u5411${SELF_DOMAIN[placementHouse]}\u3002${SELF_TAIL[placementHouse]}`
    };
  }
  function buildSeventhRulerCopy(ruler, placementHouse) {
    const star = PLANET_CN[ruler];
    if (!placementHouse || placementHouse < 1 || placementHouse > 12) {
      return {
        shortLabel: "7 \u5BAB\u4E3B\u843D\u5BAB\u5F85\u5B9A",
        text: `\u4F60\u7684 7 \u5BAB\u4E3B\u662F${star}\uFF0C\u5B83\u638C\u7BA1\u4EB2\u5BC6\u5173\u7CFB\u4E0E\u4E00\u5BF9\u4E00\u5408\u4F5C\uFF1B\u56E0\u4E3A\u51FA\u751F\u65F6\u6BB5\u8DE8\u4E86\u5BAB\u4F4D\u4EA4\u754C\uFF0C\u5B83\u7684\u5177\u4F53\u843D\u70B9\u5148\u4E0D\u4E0B\u5B9A\u8BBA\uFF0C\u53EF\u4EE5\u591A\u89C2\u5BDF\u76F8\u5904\u91CC\u7684\u5B89\u5168\u611F\u6765\u6E90\u3002`
      };
    }
    return {
      shortLabel: `7 \u5BAB\u4E3B\u98DE\u5165\u7B2C ${placementHouse} \u5BAB`,
      text: `7 \u5BAB\u4E3B${star}\u98DE\u5165\u7B2C ${placementHouse} \u5BAB\uFF0C\u4EB2\u5BC6\u5173\u7CFB\u91CC\u7684\u529F\u8BFE\u4E0E\u671F\u5F85\u66F4\u591A\u843D\u5728${RELATION_DOMAIN[placementHouse]}\u3002${RELATION_TAIL[placementHouse]}`
    };
  }
  function buildTenthRulerCopy(ruler, placementHouse) {
    const star = PLANET_CN[ruler];
    if (!placementHouse || placementHouse < 1 || placementHouse > 12) {
      return {
        shortLabel: "10 \u5BAB\u4E3B\u843D\u5BAB\u5F85\u5B9A",
        text: `\u4F60\u7684 10 \u5BAB\u4E3B\u662F${star}\uFF0C\u5B83\u6307\u5411\u804C\u4E1A\u65B9\u5411\u4E0E\u793E\u4F1A\u89D2\u8272\uFF1B\u804C\u4E1A\u53D1\u529B\u843D\u70B9\u5728\u8FD9\u6BB5\u65F6\u95F4\u91CC\u8FD8\u6709\u51FA\u5165\uFF0C\u5148\u7ED3\u5408\u5B83\u5B88\u62A4\u7684\u7B2C\u5341\u5BAB\u4E3B\u9898\u6765\u89C4\u5212\u8282\u594F\u3002`
      };
    }
    return {
      shortLabel: `10 \u5BAB\u4E3B\u98DE\u5165\u7B2C ${placementHouse} \u5BAB`,
      text: `10 \u5BAB\u4E3B${star}\u98DE\u5165\u7B2C ${placementHouse} \u5BAB\uFF0C\u4E8B\u4E1A\u53D1\u529B\u7684\u7A81\u7834\u53E3\u843D\u5728${CAREER_DOMAIN[placementHouse]}\u3002${CAREER_TAIL[placementHouse]}`
    };
  }
  function emptyHouseNotice(house, kind) {
    if (kind === "love") {
      return house === 7 ? "7 \u5BAB\u4E3A\u7A7A\u5BAB\uFF08\u5BAB\u5185\u65E0\u884C\u661F\u5E38\u9A7B\uFF09\u5E76\u4E0D\u4EE3\u8868\u5173\u7CFB\u8BAE\u9898\u7F3A\u5E2D\u3002" : `${house} \u5BAB\u4E3A\u7A7A\u5BAB\uFF08\u5BAB\u5185\u65E0\u884C\u661F\u5E38\u9A7B\uFF09\uFF0C\u53C2\u8003\u5176\u5BAB\u4E3B\u661F\u843D\u70B9\u66F4\u6E05\u695A\u3002`;
    }
    return house === 10 ? "10 \u5BAB\u4E3A\u7A7A\u5BAB\uFF08\u5BAB\u5185\u65E0\u884C\u661F\u5E38\u9A7B\uFF09\u5E76\u4E0D\u4EE3\u8868\u4E8B\u4E1A\u5E73\u6DE1\u3002" : `${house} \u5BAB\u4E3A\u7A7A\u5BAB\uFF08\u5BAB\u5185\u65E0\u884C\u661F\u5E38\u9A7B\uFF09\uFF0C\u53C2\u8003\u5176\u5BAB\u4E3B\u661F\u843D\u70B9\u66F4\u6E05\u695A\u3002`;
  }

  // packages/destiny-engine/src/astrology/dictionaries/planet-houses.ts
  var PLANET_HOUSE_READINGS = {
    sun: {
      1: "\u4F60\u5F88\u5BB9\u6613\u628A\u81EA\u6211\u610F\u5FD7\u5199\u5728\u8138\u4E0A\uFF0C\u505A\u4E8B\u6709\u4E3B\u5FC3\u9AA8\uFF0C\u6C14\u573A\u660E\u4EAE\u76F4\u63A5\u3002",
      2: "\u4F60\u901A\u8FC7\u521B\u9020\u4EF7\u503C\u4E0E\u79EF\u7D2F\u5B9E\u529B\u6765\u786E\u8BA4\u81EA\u6211\uFF0C\u5BF9\u9760\u8C31\u7684\u6536\u5165\u5F88\u6709\u8FFD\u6C42\u3002",
      3: "\u4F60\u9760\u8868\u8FBE\u3001\u5199\u4F5C\u4E0E\u5B66\u4E60\u5EFA\u7ACB\u5B58\u5728\u611F\uFF0C\u8111\u5B50\u8F6C\u5F97\u5FEB\u4E5F\u7231\u5206\u4EAB\u89C2\u70B9\u3002",
      4: "\u5BB6\u5EAD\u4E0E\u79C1\u4EBA\u9886\u5730\u662F\u4F60\u7684\u529B\u91CF\u6E90\u6CC9\uFF0C\u4F60\u5728\u4EB2\u8FD1\u7684\u4EBA\u9762\u524D\u6700\u6709\u62C5\u5F53\u3002",
      5: "\u4F60\u5728\u521B\u4F5C\u3001\u821E\u53F0\u4E0E\u70ED\u7231\u91CC\u53D1\u5149\uFF0C\u8D8A\u80FD\u505A\u81EA\u5DF1\u8D8A\u5BB9\u6613\u9047\u5230\u597D\u673A\u4F1A\u3002",
      6: "\u4F60\u5728\u628A\u65E5\u5E38\u4E8B\u52A1\u505A\u7CBE\u505A\u7EC6\u4E2D\u4F53\u73B0\u4EF7\u503C\uFF0C\u8D23\u4EFB\u611F\u5E38\u4F53\u73B0\u5728\u884C\u52A8\u7EC6\u8282\u91CC\u3002",
      7: "\u4F60\u5728\u91CD\u8981\u5173\u7CFB\u4E2D\u7167\u89C1\u81EA\u5DF1\uFF0C\u5BB9\u6613\u9047\u5230\u6709\u4E3B\u89C1\u3001\u80FD\u548C\u4F60\u5E76\u80A9\u7684\u4F19\u4F34\u3002",
      8: "\u4F60\u5BF9\u4EBA\u6027\u6DF1\u5904\u4E0E\u8D44\u6E90\u6574\u5408\u6709\u654F\u9510\u76F4\u89C9\uFF0C\u5173\u952E\u65F6\u523B\u6562\u625B\u522B\u4EBA\u4E0D\u6562\u625B\u7684\u4E8B\u3002",
      9: "\u4F60\u5411\u5F80\u66F4\u5E7F\u9614\u7684\u5929\u5730\uFF0C\u8FDB\u4FEE\u3001\u8FDC\u884C\u4E0E\u4FE1\u5FF5\u4F20\u64AD\u8BA9\u4F60\u773C\u91CC\u6709\u5149\u3002",
      10: "\u4F60\u6709\u5F88\u5F3A\u7684\u4E8B\u4E1A\u5FC3\u4E0E\u821E\u53F0\u611F\uFF0C\u613F\u610F\u4E3A\u76EE\u6807\u627F\u62C5\u8D23\u4EFB\u5E76\u88AB\u516C\u4F17\u770B\u89C1\u3002",
      11: "\u4F60\u5728\u56E2\u961F\u4E0E\u540C\u9891\u793E\u7FA4\u91CC\u53D1\u5149\uFF0C\u4E50\u4E8E\u4E3A\u5171\u540C\u7406\u60F3\u51FA\u529B\u5E76\u7EC4\u7EC7\u5927\u5BB6\u3002",
      12: "\u4F60\u7684\u529B\u91CF\u66F4\u591A\u5728\u5B89\u9759\u4E0E\u72EC\u5904\u4E2D\u84C4\u80FD\uFF0C\u5E55\u540E\u4ED8\u51FA\u548C\u5185\u5728\u4FE1\u5FF5\u662F\u4F60\u7684\u5E95\u6C14\u3002"
    },
    moon: {
      1: "\u4F60\u7684\u60C5\u7EEA\u5199\u5728\u8138\u4E0A\uFF0C\u76F4\u89C9\u654F\u9510\uFF0C\u522B\u4EBA\u5F88\u5BB9\u6613\u611F\u53D7\u5230\u4F60\u7684\u6E29\u5EA6\u3002",
      2: "\u5B89\u5168\u611F\u4E0E\u4F60\u7684\u8D22\u52A1\u72B6\u51B5\u7D27\u5BC6\u76F8\u8FDE\uFF0C\u6512\u4E0B\u8E0F\u5B9E\u79EF\u84C4\u4F1A\u8BA9\u4F60\u7761\u5F97\u66F4\u9999\u3002",
      3: "\u4F60\u9700\u8981\u901A\u8FC7\u503E\u8BC9\u548C\u6587\u5B57\u68B3\u7406\u5FC3\u60C5\uFF0C\u548C\u4EB2\u8FD1\u7684\u4EBA\u804A\u5929\u662F\u6700\u597D\u7684\u89E3\u538B\u3002",
      4: "\u5BB6\u662F\u4F60\u7684\u5145\u7535\u7AD9\uFF0C\u5E03\u7F6E\u4E00\u4E2A\u8212\u670D\u7684\u5C0F\u89D2\u843D\u5BF9\u4F60\u683C\u5916\u91CD\u8981\u3002",
      5: "\u4F60\u7684\u5FEB\u4E50\u6765\u81EA\u771F\u8BDA\u7684\u559C\u6B22\u4E0E\u521B\u9020\uFF0C\u604B\u7231\u548C\u5174\u8DA3\u5F88\u5BB9\u6613\u7275\u52A8\u5FC3\u60C5\u3002",
      6: "\u8EAB\u4F53\u72B6\u6001\u4F1A\u76F4\u63A5\u5F71\u54CD\u60C5\u7EEA\uFF0C\u628A\u4F5C\u606F\u548C\u996E\u98DF\u7406\u987A\u4F60\u7684\u5FC3\u60C5\u5C31\u7A33\u4E86\u5927\u534A\u3002",
      7: "\u4F60\u5F88\u5728\u610F\u4F34\u4FA3\u7684\u60C5\u7EEA\u53CD\u9988\uFF0C\u5173\u7CFB\u548C\u8C10\u65F6\u4F60\u7684\u72B6\u6001\u4E5F\u4F1A\u8DDF\u7740\u660E\u4EAE\u3002",
      8: "\u4F60\u7684\u60C5\u7EEA\u611F\u53D7\u5F88\u6DF1\uFF0C\u6E34\u671B\u6DF1\u5EA6\u7684\u4FE1\u4EFB\uFF0C\u4E0D\u8F7B\u6613\u5BF9\u4EBA\u655E\u5F00\u5374\u6781\u91CD\u60C5\u3002",
      9: "\u6362\u4E2A\u73AF\u5883\u3001\u8BFB\u4E00\u672C\u597D\u4E66\u6216\u63A5\u89E6\u65B0\u89C2\u5FF5\uFF0C\u80FD\u5F88\u5FEB\u629A\u5E73\u4F60\u7684\u4F4E\u843D\u3002",
      10: "\u5916\u754C\u7684\u8BC4\u4EF7\u5BB9\u6613\u7275\u52A8\u4F60\u7684\u5FC3\u60C5\uFF0C\u627E\u5230\u8BA9\u81EA\u5DF1\u6709\u6210\u5C31\u611F\u7684\u76EE\u6807\u5F88\u91CD\u8981\u3002",
      11: "\u670B\u53CB\u4E0E\u540C\u9891\u793E\u7FA4\u662F\u4F60\u7684\u60C5\u7EEA\u907F\u98CE\u6E2F\uFF0C\u88AB\u7FA4\u4F53\u63A5\u7EB3\u8BA9\u4F60\u5F88\u5B89\u5FC3\u3002",
      12: "\u4F60\u6709\u5F88\u591A\u8BF4\u4E0D\u51FA\u53E3\u7684\u5C0F\u60C5\u7EEA\uFF0C\u72EC\u5904\u3001\u542C\u97F3\u4E50\u6216\u5199\u65E5\u8BB0\u80FD\u5E2E\u4F60\u6162\u6162\u6D88\u5316\u3002"
    },
    mercury: {
      1: "\u4F60\u7ED9\u4EBA\u7684\u611F\u89C9\u673A\u7075\u5065\u8C08\uFF0C\u53CD\u5E94\u5FEB\uFF0C\u64C5\u957F\u5728\u7B2C\u4E00\u773C\u5C31\u6293\u4F4F\u91CD\u70B9\u3002",
      2: "\u4F60\u5BF9\u6570\u5B57\u3001\u4FE1\u606F\u548C\u6027\u4EF7\u6BD4\u5F88\u654F\u611F\uFF0C\u64C5\u957F\u9760\u8111\u5B50\u548C\u53E3\u624D\u53D8\u73B0\u3002",
      3: "\u4F60\u7684\u4E3B\u573A\u5C31\u662F\u6C9F\u901A\u4E0E\u5B66\u4E60\uFF0C\u5199\u4E1C\u897F\u3001\u505A\u5206\u4EAB\u6216\u7814\u7A76\u65B0\u77E5\u90FD\u5F88\u987A\u624B\u3002",
      4: "\u4F60\u5728\u5BB6\u52A1\u6216\u5BB6\u4E8B\u8BA8\u8BBA\u91CC\u4E3B\u610F\u5F88\u591A\uFF0C\u548C\u5BB6\u4EBA\u6C9F\u901A\u65F6\u8BB2\u9053\u7406\u591A\u4E8E\u8BB2\u60C5\u7EEA\u3002",
      5: "\u4F60\u7684\u521B\u610F\u70B9\u5B50\u591A\uFF0C\u5E7D\u9ED8\u611F\u548C\u8868\u8FBE\u6B32\u5728\u8F7B\u677E\u7684\u6C1B\u56F4\u91CC\u7279\u522B\u8FF7\u4EBA\u3002",
      6: "\u4F60\u505A\u4E8B\u8BB2\u65B9\u6CD5\u91CD\u6548\u7387\uFF0C\u64C5\u957F\u62C6\u89E3\u6D41\u7A0B\uFF0C\u662F\u56E2\u961F\u91CC\u7684\u6392\u9519\u9AD8\u624B\u3002",
      7: "\u4F60\u5728\u5408\u4F5C\u91CC\u8BB2\u7A76\u628A\u89C4\u5219\u8C08\u6E05\u695A\uFF0C\u826F\u597D\u7684\u6C9F\u901A\u662F\u4F60\u7EF4\u7CFB\u5173\u7CFB\u7684\u6CD5\u5B9D\u3002",
      8: "\u4F60\u64C5\u957F\u6D1E\u5BDF\u5F26\u5916\u4E4B\u97F3\uFF0C\u5BF9\u5FC3\u7406\u3001\u91D1\u878D\u6216\u9690\u79D8\u4FE1\u606F\u6709\u5929\u7136\u7684\u7A7F\u900F\u529B\u3002",
      9: "\u4F60\u7231\u601D\u8003\u5927\u95EE\u9898\uFF0C\u5916\u8BED\u3001\u6CD5\u5F8B\u3001\u54F2\u5B66\u6216\u8DE8\u6587\u5316\u8BDD\u9898\u5BB9\u6613\u6FC0\u53D1\u4F60\u7684\u70ED\u60C5\u3002",
      10: "\u4F60\u7684\u4E13\u4E1A\u8868\u8FBE\u4E0E\u7B56\u5212\u80FD\u529B\u5BB9\u6613\u5728\u804C\u573A\u88AB\u770B\u89C1\uFF0C\u9002\u5408\u9760\u8111\u529B\u548C\u65B9\u6848\u7ACB\u8DB3\u3002",
      11: "\u4F60\u5728\u793E\u7FA4\u91CC\u662F\u4FE1\u606F\u8282\u70B9\uFF0C\u70B9\u5B50\u591A\u3001\u4EBA\u8109\u5E7F\uFF0C\u603B\u80FD\u628A\u4E0D\u540C\u7684\u4EBA\u8FDE\u8D77\u6765\u3002",
      12: "\u4F60\u6709\u5F88\u591A\u5728\u8111\u6D77\u91CC\u53CD\u590D\u63A8\u6F14\u7684\u60F3\u6CD5\uFF0C\u72EC\u5904\u51A5\u60F3\u6216\u5199\u4E0B\u6765\u4F1A\u8BA9\u601D\u7EEA\u66F4\u6E05\u6670\u3002"
    },
    venus: {
      1: "\u4F60\u81EA\u5E26\u4EB2\u548C\u529B\u548C\u5BA1\u7F8E\u611F\uFF0C\u5F85\u4EBA\u8212\u670D\uFF0C\u522B\u4EBA\u5F88\u5BB9\u6613\u5BF9\u4F60\u4EA7\u751F\u597D\u611F\u3002",
      2: "\u4F60\u61C2\u5F97\u4EAB\u53D7\u751F\u6D3B\u7684\u7F8E\u597D\uFF0C\u5BA1\u7F8E\u4E5F\u80FD\u53D8\u6210\u8D5A\u94B1\u7684\u80FD\u529B\uFF0C\u4F46\u8981\u7559\u610F\u51B2\u52A8\u6D88\u8D39\u3002",
      3: "\u4F60\u8BF4\u8BDD\u597D\u542C\u6709\u5206\u5BF8\uFF0C\u6587\u5B57\u4E0E\u804A\u5929\u91CC\u81EA\u5E26\u6E29\u67D4\u6EE4\u955C\uFF0C\u4EBA\u7F18\u5F88\u4E0D\u9519\u3002",
      4: "\u4F60\u559C\u6B22\u628A\u5BB6\u5E03\u7F6E\u5F97\u6E29\u99A8\u597D\u770B\uFF0C\u5BB6\u548C\u7F8E\u7684\u4E8B\u7269\u662F\u4F60\u6700\u6DF1\u7684\u7737\u604B\u3002",
      5: "\u4F60\u7684\u6843\u82B1\u4E0E\u521B\u9020\u529B\u90FD\u5F88\u65FA\uFF0C\u604B\u7231\u3001\u827A\u672F\u548C\u73A9\u4E50\u8BA9\u4F60\u6574\u4E2A\u4EBA\u95EA\u95EA\u53D1\u5149\u3002",
      6: "\u4F60\u5728\u8212\u670D\u6709\u5E8F\u7684\u73AF\u5883\u91CC\u6548\u7387\u6700\u9AD8\uFF0C\u4E5F\u559C\u6B22\u7528\u7EC6\u81F4\u4F53\u8D34\u7167\u987E\u8EAB\u8FB9\u4EBA\u3002",
      7: "\u4F60\u5F88\u61C2\u5F97\u7ECF\u8425\u4E00\u5BF9\u4E00\u5173\u7CFB\uFF0C\u6E29\u548C\u6709\u9B45\u529B\uFF0C\u4E5F\u5BB9\u6613\u5438\u5F15\u6761\u4EF6\u4E0D\u9519\u7684\u4F19\u4F34\u3002",
      8: "\u4F60\u5728\u611F\u60C5\u91CC\u65E2\u6DF1\u60C5\u53C8\u770B\u91CD\u5438\u5F15\u529B\uFF0C\u5BF9\u4EB2\u5BC6\u5173\u7CFB\u7684\u6295\u5165\u70ED\u70C8\u800C\u4E13\u6CE8\u3002",
      9: "\u4F60\u4F1A\u88AB\u6709\u89C1\u8BC6\u3001\u6709\u683C\u8C03\u7684\u4EBA\u5438\u5F15\uFF0C\u957F\u9014\u65C5\u884C\u548C\u5F02\u57DF\u6587\u5316\u5E38\u5E26\u7ED9\u4F60\u6D6A\u6F2B\u3002",
      10: "\u4F60\u7684\u597D\u54C1\u5473\u548C\u4EBA\u9645\u624B\u8155\u80FD\u4E3A\u4E8B\u4E1A\u52A0\u5206\uFF0C\u9002\u5408\u5BA1\u7F8E\u3001\u516C\u5173\u6216\u534F\u8C03\u7C7B\u65B9\u5411\u3002",
      11: "\u4F60\u5728\u670B\u53CB\u5708\u91CC\u662F\u53D7\u6B22\u8FCE\u7684\u5F00\u5FC3\u679C\uFF0C\u5BB9\u6613\u4ECE\u670B\u53CB\u805A\u4F1A\u91CC\u9082\u9005\u7F18\u5206\u3002",
      12: "\u4F60\u6709\u4E00\u79CD\u6E29\u67D4\u9690\u5FCD\u7684\u7231\uFF0C\u5BB9\u6613\u9ED8\u9ED8\u559C\u6B22\u4E00\u4E2A\u4EBA\u6216\u6C89\u9189\u5728\u827A\u672F\u91CC\u3002"
    },
    mars: {
      1: "\u4F60\u884C\u52A8\u529B\u5341\u8DB3\uFF0C\u60F3\u505A\u7684\u4E8B\u7ACB\u523B\u5C31\u60F3\u63A8\u8FDB\uFF0C\u8EAB\u4E0A\u6709\u80A1\u8BA9\u4EBA\u4E0D\u6562\u5C0F\u77A7\u7684\u52B2\u513F\u3002",
      2: "\u4F60\u8D5A\u94B1\u548C\u4E89\u53D6\u5229\u76CA\u7684\u884C\u52A8\u529B\u5F88\u5F3A\uFF0C\u6562\u4E3A\u81EA\u5DF1\u5F00\u4EF7\uFF0C\u4E5F\u8981\u7BA1\u597D\u6025\u813E\u6C14\u6D88\u8D39\u3002",
      3: "\u4F60\u8BF4\u8BDD\u76F4\u6765\u76F4\u53BB\u3001\u4E00\u9488\u89C1\u8840\uFF0C\u8FA9\u8BBA\u548C\u884C\u52A8\u529B\u5F3A\uFF0C\u6CE8\u610F\u522B\u62A2\u8BDD\u592A\u6025\u3002",
      4: "\u4F60\u5728\u5BB6\u91CC\u884C\u52A8\u529B\u5F88\u5F3A\uFF0C\u9047\u5230\u5BB6\u4E8B\u5BB9\u6613\u6025\uFF0C\u628A\u51B2\u52B2\u7528\u5728\u6574\u7406\u6539\u9020\u4E0A\u66F4\u597D\u3002",
      5: "\u4F60\u5728\u604B\u7231\u4E0E\u7ADE\u6280\u91CC\u4E3B\u52A8\u70ED\u60C5\uFF0C\u8FFD\u6C42\u559C\u6B22\u7684\u4E1C\u897F\u65F6\u5F88\u6709\u7206\u53D1\u529B\u3002",
      6: "\u4F60\u5E72\u6D3B\u5229\u7D22\u3001\u80FD\u625B\u5F3A\u5EA6\uFF0C\u9002\u5408\u9700\u8981\u4F53\u80FD\u4E0E\u6267\u884C\u529B\u7684\u5DE5\u4F5C\uFF0C\u6CE8\u610F\u52B3\u9038\u7ED3\u5408\u3002",
      7: "\u4F60\u5728\u5173\u7CFB\u91CC\u65E2\u6709\u70ED\u60C5\u4E5F\u5BB9\u6613\u6709\u6469\u64E6\uFF0C\u628A\u7ADE\u4E89\u5FC3\u8F6C\u6210\u4E00\u8D77\u95EF\u5173\u7684\u52A8\u529B\u66F4\u68D2\u3002",
      8: "\u4F60\u610F\u5FD7\u529B\u987D\u5F3A\uFF0C\u9762\u5BF9\u5371\u673A\u6709\u60CA\u4EBA\u7684\u53CD\u5F39\u529B\uFF0C\u5BF9\u6B32\u671B\u4E5F\u5F88\u6562\u76F4\u7403\u8868\u8FBE\u3002",
      9: "\u4F60\u4E3A\u4E86\u4FE1\u4EF0\u548C\u89C2\u70B9\u6562\u636E\u7406\u529B\u4E89\uFF0C\u957F\u9014\u65C5\u884C\u6216\u5F00\u62D3\u65B0\u9886\u57DF\u5F88\u6709\u51B2\u52B2\u3002",
      10: "\u4F60\u4E8B\u4E1A\u5FC3\u5F88\u5F3A\u3001\u6562\u6253\u6562\u62FC\uFF0C\u9762\u5BF9\u7ADE\u4E89\u4E0D\u9000\u7F29\uFF0C\u5BB9\u6613\u5728\u804C\u573A\u51B2\u5230\u524D\u9762\u3002",
      11: "\u4F60\u5728\u56E2\u961F\u91CC\u662F\u6709\u53F7\u53EC\u529B\u7684\u884C\u52A8\u6D3E\uFF0C\u6562\u4E3A\u670B\u53CB\u4E24\u808B\u63D2\u5200\uFF0C\u4E5F\u613F\u63A8\u52A8\u6539\u53D8\u3002",
      12: "\u4F60\u7684\u5F88\u591A\u706B\u6C14\u4E60\u60EF\u5F80\u5FC3\u91CC\u538B\uFF0C\u627E\u5230\u8FD0\u52A8\u7684\u51FA\u53E3\u6BD4\u95F7\u7740\u751F\u6C14\u66F4\u5065\u5EB7\u3002"
    },
    jupiter: {
      1: "\u4F60\u5929\u751F\u5E26\u7740\u4E50\u89C2\u4E0E\u8C41\u8FBE\u7684\u6C14\u573A\uFF0C\u5F85\u4EBA\u6177\u6168\uFF0C\u8FD0\u6C14\u5E38\u85CF\u5728\u4F60\u7684\u597D\u5FC3\u6001\u91CC\u3002",
      2: "\u4F60\u5BF9\u673A\u4F1A\u4E0E\u8D22\u5BCC\u6709\u5F00\u9614\u7684\u773C\u5149\uFF0C\u5BB9\u6613\u9047\u5230\u6269\u5F20\u6536\u5165\u7684\u5951\u673A\uFF0C\u7559\u610F\u522B\u8D2A\u591A\u3002",
      3: "\u4F60\u5B66\u4E60\u9762\u5E7F\u3001\u8868\u8FBE\u6709\u611F\u67D3\u529B\uFF0C\u64C5\u957F\u628A\u590D\u6742\u9053\u7406\u8BB2\u5F97\u901A\u4FD7\u6613\u61C2\u3002",
      4: "\u4F60\u5BB9\u6613\u62E5\u6709\u5BBD\u539A\u7684\u5BB6\u5EAD\u652F\u6301\u6216\u5BBD\u655E\u7684\u5C45\u4F4F\u7A7A\u95F4\uFF0C\u5185\u5FC3\u5E95\u6C14\u6BD4\u8F83\u8DB3\u3002",
      5: "\u4F60\u5728\u521B\u4F5C\u3001\u604B\u7231\u4E0E\u821E\u53F0\u4E0A\u8FD0\u6C14\u4E0D\u9519\uFF0C\u5927\u80C6\u5C55\u793A\u81EA\u5DF1\u5E38\u6709\u610F\u5916\u7684\u60CA\u559C\u3002",
      6: "\u4F60\u5DE5\u4F5C\u4EBA\u7F18\u597D\u3001\u5BB9\u6613\u9047\u5230\u8D35\u4EBA\u5E26\u6559\uFF0C\u628A\u56E2\u961F\u6C1B\u56F4\u5E26\u5F97\u79EF\u6781\u662F\u4F60\u7684\u957F\u5904\u3002",
      7: "\u4F60\u5728\u5408\u4F5C\u4E0E\u5A5A\u604B\u4E2D\u5BB9\u6613\u9047\u5230\u6761\u4EF6\u4F18\u8D8A\u3001\u773C\u754C\u5F00\u9614\u7684\u5BF9\u8C61\uFF0C\u5F7C\u6B64\u80FD\u4E92\u76F8\u6210\u5C31\u3002",
      8: "\u4F60\u5728\u8D44\u6E90\u6574\u5408\u3001\u6295\u8D44\u773C\u5149\u4E0E\u5371\u673A\u8F6C\u673A\u4E0A\u6709\u8FC7\u4EBA\u76F4\u89C9\uFF0C\u5BB9\u6613\u5F97\u5230\u4ED6\u4EBA\u52A9\u529B\u3002",
      9: "\u8FD9\u662F\u6728\u661F\u6700\u8212\u670D\u7684\u9886\u57DF\u4E4B\u4E00\uFF0C\u9AD8\u7B49\u6559\u80B2\u3001\u8FDC\u65B9\u65C5\u884C\u4E0E\u54F2\u5B66\u601D\u8003\u90FD\u65FA\u4F60\u3002",
      10: "\u4F60\u5BB9\u6613\u5728\u4E8B\u4E1A\u4E2D\u9047\u5230\u63D0\u643A\u4F60\u7684\u4F2F\u4E50\uFF0C\u683C\u5C40\u5927\u3001\u770B\u5F97\u8FDC\uFF0C\u9002\u5408\u5F80\u66F4\u9AD8\u5E73\u53F0\u8D70\u3002",
      11: "\u4F60\u7684\u8D35\u4EBA\u8FD0\u5E38\u85CF\u5728\u670B\u53CB\u4E0E\u5927\u793E\u7FA4\u91CC\uFF0C\u4E50\u4E8E\u52A9\u4EBA\u4E5F\u4F1A\u7ED9\u4F60\u5E26\u6765\u4E30\u539A\u56DE\u9988\u3002",
      12: "\u4F60\u6709\u79CD\u88AB\u51A5\u51A5\u4E4B\u4E2D\u7167\u62C2\u7684\u5E78\u8FD0\u611F\uFF0C\u6148\u60B2\u5FC3\u3001\u5185\u5728\u4FE1\u4EF0\u4E0E\u798F\u62A5\u662F\u4F60\u7684\u62A4\u8EAB\u7B26\u3002"
    },
    saturn: {
      1: "\u4F60\u7ED9\u4EBA\u7A33\u91CD\u9760\u8C31\u7684\u7B2C\u4E00\u5370\u8C61\uFF0C\u5C11\u5E74\u8001\u6210\uFF0C\u8D8A\u6210\u719F\u8D8A\u6709\u81EA\u5DF1\u7684\u5473\u9053\u3002",
      2: "\u4F60\u5BF9\u91D1\u94B1\u8C28\u614E\u52A1\u5B9E\uFF0C\u6512\u94B1\u9760\u7684\u662F\u957F\u671F\u89C4\u5212\uFF0C\u8E0F\u5B9E\u79EF\u7D2F\u7EC8\u4F1A\u6362\u6765\u4E30\u539A\u56DE\u62A5\u3002",
      3: "\u4F60\u8BF4\u8BDD\u614E\u91CD\u3001\u903B\u8F91\u4E25\u5BC6\uFF0C\u5B66\u4E60\u4E0A\u559C\u6B22\u4E00\u6B65\u4E00\u4E2A\u811A\u5370\uFF0C\u4E0D\u8D70\u82B1\u67B6\u5B50\u3002",
      4: "\u4F60\u65E9\u671F\u53EF\u80FD\u80CC\u8D1F\u8F83\u591A\u5BB6\u5EAD\u8D23\u4EFB\uFF0C\u628A\u6839\u57FA\u6253\u7A33\u540E\u4F60\u4F1A\u6210\u4E3A\u5BB6\u91CC\u771F\u6B63\u7684\u9760\u5C71\u3002",
      5: "\u4F60\u5728\u604B\u7231\u548C\u7231\u597D\u4E0A\u504F\u8BA4\u771F\u6162\u70ED\uFF0C\u4E00\u65E6\u6295\u5165\u5C31\u5F88\u957F\u4E45\uFF0C\u522B\u592A\u7ED9\u81EA\u5DF1\u8BBE\u9650\u3002",
      6: "\u4F60\u6709\u5F88\u5F3A\u7684\u6267\u884C\u7EAA\u5F8B\u548C\u8010\u529B\uFF0C\u9002\u5408\u9700\u8981\u4E13\u4E1A\u95E8\u69DB\u4E0E\u957F\u671F\u575A\u6301\u7684\u5DE5\u4F5C\u3002",
      7: "\u4F60\u5728\u5173\u7CFB\u91CC\u91CD\u627F\u8BFA\u3001\u6015\u8F7B\u8BFA\uFF0C\u6162\u70ED\u6311\u9009\u51FA\u7684\u4F34\u4FA3\u5F80\u5F80\u7ECF\u5F97\u8D77\u65F6\u95F4\u8003\u9A8C\u3002",
      8: "\u4F60\u5BF9\u98CE\u9669\u6709\u672C\u80FD\u7684\u8B66\u60D5\uFF0C\u7406\u8D22\u4FDD\u5B88\u7A33\u5065\uFF0C\u9762\u5BF9\u6DF1\u5C42\u4FE1\u4EFB\u9700\u8981\u66F4\u591A\u65F6\u95F4\u3002",
      9: "\u4F60\u5B66\u4E1C\u897F\u559C\u6B22\u8FFD\u6839\u6EAF\u6E90\u3001\u5EFA\u7ACB\u4F53\u7CFB\uFF0C\u4E13\u4E1A\u6DF1\u9020\u867D\u6162\u5374\u80FD\u8D70\u5F97\u5F88\u8FDC\u3002",
      10: "\u8FD9\u4E2A\u4F4D\u7F6E\u5F3A\u8C03\u5927\u5668\u665A\u6210\uFF0C\u4F60\u625B\u5F97\u4F4F\u538B\u529B\u3001\u4E00\u6B65\u4E00\u4E2A\u811A\u5370\uFF0C\u804C\u4F4D\u4E0E\u58F0\u671B\u4F1A\u968F\u8D44\u5386\u7A33\u6B65\u62AC\u5347\u3002",
      11: "\u4F60\u4EA4\u53CB\u91CD\u8D28\u4E0D\u91CD\u91CF\uFF0C\u5708\u5B50\u4E0D\u5927\u4F46\u90FD\u662F\u7ECF\u5F97\u8D77\u4E8B\u7684\u8001\u670B\u53CB\u3002",
      12: "\u4F60\u4E60\u60EF\u628A\u538B\u529B\u548C\u5B64\u72EC\u85CF\u8D77\u6765\u81EA\u5DF1\u6D88\u5316\uFF0C\u5B66\u4F1A\u6C42\u52A9\u4F1A\u8BA9\u5185\u5FC3\u8F7B\u677E\u5F88\u591A\u3002"
    }
  };
  function planetHouseText(body, house) {
    if (!house || house < 1 || house > 12) return null;
    const row = PLANET_HOUSE_READINGS[body];
    if (!row) return null;
    return `${PLANET_CN[body]}\u843D\u7B2C ${house} \u5BAB\uFF1A${row[house]}`;
  }

  // packages/destiny-engine/src/astrology/dictionaries/aspect-readings.ts
  var SPECIFIC = {
    "moon:sun:conjunction": {
      energy: "\u81EA\u6211\u610F\u5FD7\u4E0E\u60C5\u7EEA\u9700\u8981\u540C\u9891\uFF0C\u4F60\u5F88\u96BE\u957F\u671F\u88C5\u51FA\u53E6\u4E00\u4E2A\u6837\u5B50\u3002",
      life: "\u60F3\u505A\u548C\u5B89\u5FC3\u5E38\u662F\u540C\u4E00\u4EF6\u4E8B\uFF0C\u51B3\u65AD\u5FEB\uFF0C\u4F46\u4E5F\u5BB9\u6613\u53EA\u8BA4\u81EA\u5DF1\u7684\u7406\u3002",
      practice: "\u505A\u4E00\u6B21\u91CD\u8981\u51B3\u5B9A\u524D\uFF0C\u5148\u95EE\u8FD9\u662F\u771F\u5FC3\u60F3\u505A\uFF0C\u8FD8\u662F\u53EA\u60F3\u88AB\u5B89\u6170\u3002"
    },
    "moon:sun:opposition": {
      energy: "\u5916\u5728\u76EE\u6807\u4E0E\u5185\u5728\u5B89\u5168\u611F\u50CF\u4E24\u7AEF\u781D\u7801\uFF0C\u62C9\u626F\u4E2D\u4E5F\u4E92\u76F8\u6210\u5168\u3002",
      life: "\u5FD9\u4E8B\u4E1A\u65F6\u4E8F\u6B20\u751F\u6D3B\uFF0C\u987E\u751F\u6D3B\u65F6\u53C8\u7126\u8651\u8FDB\u5EA6\uFF0C\u5BB9\u6613\u5468\u671F\u6027\u6447\u6446\u3002",
      practice: "\u628A\u4E00\u5468\u5206\u6210\u4E24\u534A\uFF0C\u4E00\u5929\u8FFD\u7ED3\u679C\uFF0C\u4E00\u5929\u4E13\u95E8\u7167\u987E\u7761\u7720\u548C\u5403\u996D\u3002"
    },
    "moon:sun:square": {
      energy: "\u7406\u667A\u60F3\u62B5\u8FBE\u7684\u65B9\u5411\uFF0C\u5E38\u649E\u4E0A\u60C5\u7EEA\u5C1A\u672A\u51C6\u5907\u597D\u7684\u95E8\u69DB\u3002",
      life: "\u4F60\u5E38\u5728\u300C\u5E94\u8BE5\u505A\u300D\u548C\u300C\u60F3\u4F11\u606F\u300D\u4E4B\u95F4\u5185\u8017\uFF0C\u903C\u592A\u7D27\u53CD\u800C\u62D6\u5EF6\u3002",
      practice: "\u72B6\u6001\u5361\u4F4F\u65F6\u5148\u79BB\u5F00\u5DE5\u4F4D\u8D70\u5341\u5206\u949F\uFF0C\u56DE\u6765\u53EA\u5207\u6700\u5C0F\u7684\u4E00\u6B65\u3002"
    },
    "moon:sun:trine": {
      energy: "\u5FC3\u91CC\u60F3\u8981\u4EC0\u4E48\uFF0C\u884C\u52A8\u4E0A\u5C31\u613F\u610F\u53BB\u8FFD\uFF0C\u5185\u5728\u534F\u8C03\u662F\u5E95\u76D8\u3002",
      life: "\u9002\u5E94\u529B\u5F3A\uFF0C\u9047\u4E8B\u5148\u7A33\u4F4F\u81EA\u5DF1\u518D\u63A8\u8FDB\uFF0C\u8EAB\u8FB9\u4EBA\u8DDF\u4F60\u76F8\u5904\u89C9\u5F97\u7701\u5FC3\u3002",
      practice: "\u628A\u8FD9\u4EFD\u987A\u7545\u7528\u5728\u5E26\u52A8\u8EAB\u8FB9\u4EBA\u4E0A\uFF0C\u4E3B\u52A8\u63A8\u4E00\u6B21\u5408\u4F5C\u6216\u9080\u7EA6\u3002"
    },
    "moon:sun:sextile": {
      energy: "\u611F\u6027\u4E0E\u7406\u6027\u6709\u6E29\u548C\u7684\u8FDE\u63A5\u53E3\uFF0C\u613F\u610F\u7ED9\u5F7C\u6B64\u8C03\u6574\u7559\u7A7A\u95F4\u3002",
      life: "\u9047\u5230\u6469\u64E6\u4F60\u61C2\u5F97\u627E\u53F0\u9636\u4E0B\uFF0C\u65E5\u5E38\u5C0F\u4E8B\u4E0D\u5BB9\u6613\u5347\u7EA7\u6210\u5927\u77DB\u76FE\u3002",
      practice: "\u6BCF\u5468\u5199\u4E09\u884C\u5C0F\u590D\u76D8\uFF0C\u8BB0\u4E0B\u300C\u628A\u60C5\u7EEA\u8BF4\u6E05\u695A\u300D\u5E26\u6765\u7684\u597D\u7ED3\u679C\u3002"
    },
    "saturn:sun:conjunction": {
      energy: "\u81EA\u6211\u8981\u6C42\u4E0E\u8D23\u4EFB\u610F\u8BC6\u538B\u5F97\u5F88\u5B9E\uFF0C\u4E60\u60EF\u7528\u6210\u679C\u8BC1\u660E\u5206\u91CF\u3002",
      life: "\u522B\u4EBA\u89C9\u5F97\u4F60\u53EF\u9760\u80FD\u625B\u4E8B\uFF0C\u4F60\u81EA\u5DF1\u5374\u5E38\u89C9\u5F97\u8FD8\u4E0D\u591F\u597D\u3001\u4E0D\u6562\u505C\u3002",
      practice: "\u628A\u300C\u5FC5\u987B\u505A\u5230\u4E00\u767E\u5206\u300D\u6539\u6210\u300C\u5148\u4EA4\u4E00\u7248\u4E03\u5341\u5206\u7684\u8349\u7A3F\u300D\u3002"
    },
    "saturn:sun:square": {
      energy: "\u6743\u5A01\u671F\u5F85\u4E0E\u81EA\u6211\u610F\u5FD7\u8F83\u52B2\uFF0C\u603B\u5728\u7B49\u4E00\u4E2A\u88AB\u8BA4\u53EF\u7684\u65F6\u523B\u3002",
      life: "\u9762\u5BF9\u4E25\u82DB\u6807\u51C6\u6216\u5F3A\u52BF\u4E0A\u7EA7\u5BB9\u6613\u7D27\u7EF7\uFF0C\u6015\u88AB\u5426\u5B9A\u800C\u4E0D\u6562\u8BD5\u9519\u3002",
      practice: "\u6311\u51FA\u4E00\u4EF6\u4F60\u505A\u5F97\u4E0D\u9519\u7684\u5C0F\u4E8B\u5199\u4E0B\u6765\uFF0C\u8BA4\u771F\u8BA4\u53EF\u81EA\u5DF1\u4E00\u6B21\u3002"
    },
    "saturn:sun:opposition": {
      energy: "\u60F3\u6210\u4E3A\u7684\u6837\u5B50\u4E0E\u5916\u754C\u89C4\u5219\u6B63\u9762\u76F8\u5BF9\uFF0C\u9700\u8981\u957F\u671F\u78E8\u5408\u3002",
      life: "\u5408\u4F5C\u6216\u804C\u573A\u91CC\u5E38\u611F\u89C9\u88AB\u7EA6\u675F\uFF0C\u5BB9\u6613\u628A\u8D23\u4EFB\u5168\u63FD\u5230\u81EA\u5DF1\u8EAB\u4E0A\u3002",
      practice: "\u5199\u4E0B\u300C\u6211\u9009\u62E9\u627F\u62C5\u7684\u90E8\u5206\u300D\uFF0C\u628A\u672C\u5C5E\u4E8E\u522B\u4EBA\u7684\u8D23\u4EFB\u8FD8\u56DE\u53BB\u3002"
    },
    "jupiter:sun:conjunction": {
      energy: "\u4FE1\u5FF5\u4E0E\u81EA\u6211\u6269\u5F20\u62E7\u6210\u4E00\u80A1\u52B2\uFF0C\u5BF9\u672A\u6765\u5929\u7136\u62B1\u6709\u4FE1\u5FC3\u3002",
      life: "\u673A\u4F1A\u548C\u8D35\u4EBA\u5BB9\u6613\u9760\u8FD1\u4F60\uFF0C\u4F46\u6709\u65F6\u644A\u5B50\u94FA\u592A\u5927\u3001\u7B54\u5E94\u5F97\u592A\u6EE1\u3002",
      practice: "\u6BCF\u6B21\u65B0\u63A5\u673A\u4F1A\u65F6\u5148\u5199\u4E0B\u8981\u653E\u5F03\u4EC0\u4E48\uFF0C\u786E\u4FDD\u7CBE\u529B\u7559\u6709\u4F59\u91CF\u3002"
    },
    "jupiter:sun:trine": {
      energy: "\u4E50\u89C2\u4E0E\u884C\u52A8\u529B\u76F8\u4E92\u6ECB\u517B\uFF0C\u987A\u5883\u91CC\u5F88\u5BB9\u6613\u6EDA\u8D77\u96EA\u7403\u3002",
      life: "\u9047\u5230\u574E\u513F\u6062\u590D\u5F97\u5FEB\uFF0C\u522B\u4EBA\u4E5F\u613F\u610F\u628A\u597D\u6D88\u606F\u7B2C\u4E00\u4E2A\u544A\u8BC9\u4F60\u3002",
      practice: "\u8D81\u624B\u987A\u63A8\u8FDB\u90A3\u4EF6\u4E00\u76F4\u60F3\u505A\u7684\u5927\u8BA1\u5212\uFF0C\u628A\u7B2C\u4E00\u6B65\u5199\u8FDB\u65E5\u5386\u3002"
    },
    "moon:saturn:conjunction": {
      energy: "\u60C5\u7EEA\u88AB\u8D23\u4EFB\u5305\u88F9\u5F97\u5F88\u4E25\u5B9E\uFF0C\u4E60\u60EF\u5148\u5904\u7406\u95EE\u9898\u518D\u5904\u7406\u611F\u53D7\u3002",
      life: "\u96BE\u8FC7\u65F6\u4E0D\u7231\u9EBB\u70E6\u522B\u4EBA\uFF0C\u5E38\u88AB\u5938\u6210\u719F\uFF0C\u591C\u6DF1\u4EBA\u9759\u5374\u5BB9\u6613\u5B64\u5355\u3002",
      practice: "\u627E\u4E00\u4F4D\u4FE1\u5F97\u8FC7\u7684\u670B\u53CB\uFF0C\u628A\u300C\u6211\u6CA1\u4E8B\u300D\u6362\u6210\u300C\u6211\u4ECA\u5929\u6709\u70B9\u7D2F\u300D\u3002"
    },
    "moon:saturn:square": {
      energy: "\u60C5\u7EEA\u5B89\u5168\u611F\u4E0E\u73B0\u5B9E\u538B\u529B\u4EA4\u950B\uFF0C\u653E\u677E\u5BF9\u4F60\u50CF\u4E00\u95E8\u529F\u8BFE\u3002",
      life: "\u9047\u5230\u538B\u529B\u5148\u81EA\u8D23\u6216\u5148\u5E72\u6D3B\uFF0C\u5F88\u96BE\u5FC3\u5B89\u7406\u5F97\u5730\u4F11\u606F\u3002",
      practice: "\u7ED9\u653E\u677E\u8BBE\u4E00\u4E2A\u5177\u4F53\u95F9\u949F\uFF0C\u5230\u70B9\u5141\u8BB8\u81EA\u5DF1\u540D\u6B63\u8A00\u987A\u5730\u505C\u4E0B\u6765\u3002"
    },
    "moon:venus:conjunction": {
      energy: "\u60C5\u7EEA\u4E0E\u5BA1\u7F8E\u7ED1\u5F97\u5F88\u7D27\uFF0C\u611F\u53D7\u529B\u7EC6\u817B\uFF0C\u5929\u7136\u4EB2\u8FD1\u7F8E\u4E0E\u6E29\u67D4\u3002",
      life: "\u65E2\u80FD\u7167\u987E\u522B\u4EBA\u5FC3\u60C5\u4E5F\u5F88\u61C2\u60C5\u8C03\uFF0C\u4F46\u5BB9\u6613\u4E3A\u548C\u8C10\u54BD\u4E0B\u59D4\u5C48\u3002",
      practice: "\u4E0B\u4E00\u6B21\u5FC3\u91CC\u4E0D\u8212\u670D\u65F6\uFF0C\u5148\u8BF4\u51FA\u81EA\u5DF1\u7684\u9700\u8981\u518D\u987E\u53CA\u6C14\u6C1B\u3002"
    },
    "mars:venus:conjunction": {
      energy: "\u7231\u4E0E\u884C\u52A8\u8D34\u5F97\u5F88\u8FD1\uFF0C\u559C\u6B22\u4E00\u4E2A\u4EBA\u5C31\u4F1A\u60F3\u9760\u8FD1\u3001\u60F3\u884C\u52A8\u3002",
      life: "\u611F\u60C5\u91CC\u65E2\u6709\u5438\u5F15\u529B\u4E5F\u6709\u70ED\u5EA6\uFF0C\u8282\u594F\u5FEB\uFF0C\u6025\u8D77\u6765\u5076\u5C14\u545B\u4EBA\u3002",
      practice: "\u60F3\u8131\u53E3\u800C\u51FA\u6307\u8D23\u65F6\u505C\u4E09\u79D2\uFF0C\u6362\u6210\u4E00\u53E5\u300C\u6211\u6709\u70B9\u7740\u6025\u300D\u3002"
    },
    "mars:venus:square": {
      energy: "\u60F3\u8981\u7684\u4EB2\u5BC6\u611F\u4E0E\u81EA\u7531\u6FC0\u60C5\u8F83\u52B2\uFF0C\u5438\u5F15\u4E0E\u6469\u64E6\u540C\u6E90\u3002",
      life: "\u5BB9\u6613\u88AB\u6709\u5F20\u529B\u7684\u4EBA\u5438\u5F15\uFF0C\u771F\u4EB2\u8FD1\u4E86\u53C8\u70E6\u88AB\u7BA1\uFF0C\u8282\u594F\u5FFD\u51B7\u5FFD\u70ED\u3002",
      practice: "\u548C\u4F34\u4FA3\u7EA6\u5B9A\u6BCF\u5468\u4E00\u6B21\u4E0D\u8C08\u538B\u529B\u7684\u300C\u8F7B\u7EA6\u4F1A\u300D\uFF0C\u53EA\u505A\u5F00\u5FC3\u7684\u4E8B\u3002"
    },
    "mars:venus:trine": {
      energy: "\u5BA1\u7F8E\u4E0E\u884C\u52A8\u529B\u914D\u5408\u9ED8\u5951\uFF0C\u4F60\u7684\u559C\u6B22\u81EA\u7136\u800C\u4E0D\u62E7\u5DF4\u3002",
      life: "\u4EBA\u9645\u91CC\u5766\u8361\u6709\u9B45\u529B\uFF0C\u8FFD\u70ED\u7231\u7684\u4E8B\u4E0D\u62D6\u6C93\uFF0C\u6843\u82B1\u4E0E\u521B\u610F\u90FD\u987A\u3002",
      practice: "\u628A\u8FD9\u4EFD\u70ED\u5EA6\u7528\u5728\u624B\u4F5C\u3001\u7A7F\u642D\u6216\u4E00\u6B21\u4E3B\u52A8\u9080\u7EA6\u4E0A\u3002"
    },
    "jupiter:venus:conjunction": {
      energy: "\u7231\u4E0E\u6177\u6168\u53E0\u52A0\u5728\u4E00\u8D77\uFF0C\u5BF9\u751F\u6D3B\u548C\u559C\u6B22\u7684\u4EBA\u51FA\u624B\u5927\u65B9\u3002",
      life: "\u5BB9\u6613\u6536\u83B7\u5584\u610F\u4E0E\u9988\u8D60\uFF0C\u4EBA\u7F18\u597D\uFF0C\u6709\u65F6\u4E5F\u9AD8\u4F30\u5F7C\u6B64\u7684\u627F\u53D7\u529B\u3002",
      practice: "\u8BF7\u5BA2\u6216\u9001\u793C\u524D\u5148\u770B\u4E00\u773C\u672C\u6708\u9884\u7B97\uFF0C\u8BA9\u6E29\u67D4\u4E5F\u6709\u5206\u5BF8\u3002"
    },
    "jupiter:venus:trine": {
      energy: "\u6109\u60A6\u611F\u4E0E\u5F00\u9614\u5EA6\u81EA\u7136\u6D41\u52A8\uFF0C\u8EAB\u4E0A\u6709\u4E00\u79CD\u8BA9\u4EBA\u653E\u677E\u7684\u6C14\u573A\u3002",
      life: "\u5BF9\u7F8E\u548C\u827A\u672F\u6709\u654F\u9510\u76F4\u89C9\uFF0C\u793E\u4EA4\u573A\u5408\u5BB9\u6613\u9047\u5230\u8C08\u5F97\u6765\u7684\u4EBA\u3002",
      practice: "\u5B89\u6392\u4E00\u6B21\u770B\u5C55\u3001\u542C\u73B0\u573A\u6216\u53BB\u4E00\u5BB6\u6536\u85CF\u5F88\u4E45\u7684\u5C0F\u5E97\u3002"
    },
    "mars:saturn:conjunction": {
      energy: "\u6CB9\u95E8\u4E0E\u5239\u8F66\u8E29\u5728\u540C\u4E00\u5904\uFF0C\u65E2\u6709\u72E0\u52B2\u53C8\u6781\u5EA6\u8C28\u614E\u3002",
      life: "\u505A\u4E8B\u524D\u53CD\u590D\u8BC4\u4F30\u98CE\u9669\uFF0C\u4E00\u65E6\u542F\u52A8\u5C31\u5F88\u80FD\u575A\u6301\uFF0C\u542F\u52A8\u5374\u5F88\u8D39\u52B2\u3002",
      practice: "\u628A\u65B0\u9879\u76EE\u5207\u51FA\u5341\u5206\u949F\u300C\u5141\u8BB8\u7C97\u7CD9\u300D\u7684\u8BD5\u7528\u7248\uFF0C\u5148\u8DD1\u8D77\u6765\u3002"
    },
    "mars:saturn:square": {
      energy: "\u884C\u52A8\u529B\u649E\u4E0A\u73B0\u5B9E\u963B\u529B\uFF0C\u60F3\u5FEB\u65F6\u603B\u88AB\u89C4\u5219\u6216\u7EC6\u8282\u62D6\u4F4F\u3002",
      life: "\u5BB9\u6613\u5728\u5173\u952E\u65F6\u523B\u618B\u7740\u4E00\u80A1\u706B\uFF0C\u89C9\u5F97\u4ED8\u51FA\u591A\u5374\u88AB\u5361\u4F4F\u3002",
      practice: "\u628A\u963B\u529B\u62C6\u6210\u4E09\u4E2A\u5177\u4F53\u73AF\u8282\uFF0C\u9010\u6761\u53BB\u627E\u5BF9\u5E94\u7684\u4EBA\u5BF9\u9F50\u3002"
    },
    "mars:saturn:opposition": {
      energy: "\u51B2\u52B2\u4E0E\u5916\u90E8\u9650\u5236\u4E24\u7AEF\u62D4\u6CB3\uFF0C\u5728\u300C\u51B2\u51FA\u53BB\u300D\u4E0E\u300C\u88AB\u6309\u4F4F\u300D\u95F4\u5207\u6362\u3002",
      life: "\u5BB9\u6613\u78B0\u5230\u8282\u594F\u4E0D\u5408\u7684\u5408\u4F5C\u65B9\uFF0C\u786C\u9876\u5BB9\u6613\u4E24\u8D25\u4FF1\u4F24\u3002",
      practice: "\u5148\u7528\u4E66\u9762\u5217\u51FA\u4E8B\u5B9E\u5206\u6B67\uFF0C\u518D\u7EA6\u4E00\u6B21\u53EA\u8C08\u89E3\u51B3\u65B9\u6848\u7684\u6C9F\u901A\u3002"
    },
    "mercury:venus:conjunction": {
      energy: "\u601D\u8003\u4E0E\u5BA1\u7F8E\u878D\u4E3A\u4E00\u4F53\uFF0C\u4F60\u7684\u8BDD\u81EA\u5E26\u5206\u5BF8\u548C\u753B\u9762\u611F\u3002",
      life: "\u5199\u4E1C\u897F\u3001\u804A\u5929\u6216\u8C08\u5408\u4F5C\u90FD\u5F88\u6709\u8BF4\u670D\u529B\uFF0C\u522B\u4EBA\u7231\u542C\u4F60\u7684\u60F3\u6CD5\u3002",
      practice: "\u628A\u6700\u8FD1\u6512\u7684\u4E00\u4E2A\u597D\u60F3\u6CD5\u5199\u6210\u77ED\u6587\u6848\u53D1\u51FA\u53BB\uFF0C\u8BA9\u5B83\u88AB\u770B\u89C1\u3002"
    },
    "mars:mercury:conjunction": {
      energy: "\u601D\u7EF4\u8DD1\u5F97\u50CF\u5200\u950B\u4E00\u6837\u5FEB\uFF0C\u60F3\u5230\u5C31\u7ACB\u523B\u60F3\u4E89\u8FA9\u6216\u63A8\u8FDB\u3002",
      life: "\u6293\u91CD\u70B9\u6781\u51C6\u3001\u53CD\u5E94\u654F\u6377\uFF0C\u4F46\u7D2F\u4E86\u7684\u65F6\u5019\u8BF4\u8BDD\u5BB9\u6613\u5E26\u523A\u3002",
      practice: "\u53D1\u91CD\u8981\u6D88\u606F\u524D\u91CD\u8BFB\u7B2C\u4E00\u53E5\uFF0C\u628A\u8D28\u95EE\u53E5\u6539\u6210\u9648\u8FF0\u53E5\u3002"
    },
    "mars:mercury:trine": {
      energy: "\u8111\u5B50\u4E0E\u624B\u811A\u914D\u5408\u5229\u843D\uFF0C\u5224\u65AD\u4E00\u505A\u51FA\u6765\u5C31\u80FD\u6267\u884C\u3002",
      life: "\u5904\u7406\u7A81\u53D1\u72B6\u51B5\u5F88\u62FF\u624B\uFF0C\u8C08\u5224\u6216\u4E34\u573A\u5E94\u53D8\u5E38\u80FD\u5360\u5F97\u4E0A\u98CE\u3002",
      practice: "\u7528\u8FD9\u4EFD\u5229\u843D\u6E05\u7406\u4E00\u4EF6\u62D6\u4E86\u5F88\u4E45\u7684\u6C9F\u901A\u6216\u5408\u540C\u5C3E\u6B3E\u3002"
    },
    "saturn:venus:conjunction": {
      energy: "\u6DF1\u60C5\u4E0E\u514B\u5236\u53E0\u5728\u4E00\u8D77\uFF0C\u4E0D\u8F7B\u6613\u52A8\u5FC3\uFF0C\u52A8\u5FC3\u4E86\u5C31\u60F3\u8D1F\u8D23\u3002",
      life: "\u6311\u9009\u670B\u53CB\u4E0E\u4F34\u4FA3\u95E8\u69DB\u9AD8\uFF0C\u5B81\u7F3A\u6BCB\u6EE5\uFF0C\u719F\u6089\u540E\u624D\u53D1\u73B0\u5F88\u6DF1\u60C5\u3002",
      practice: "\u7ED9\u5728\u610F\u7684\u4EBA\u591A\u4E00\u4E2A\u53E3\u5934\u80AF\u5B9A\uFF0C\u522B\u8BA9\u597D\u5FC3\u53EA\u85CF\u5728\u884C\u52A8\u91CC\u3002"
    },
    "saturn:venus:square": {
      energy: "\u6E34\u671B\u4EB2\u5BC6\u7684\u5FC3\u88AB\u73B0\u5B9E\u987E\u8651\u62C9\u4F4F\uFF0C\u603B\u62C5\u5FC3\u81EA\u5DF1\u4E0D\u591F\u597D\u3002",
      life: "\u5728\u559C\u6B22\u7684\u4EBA\u9762\u524D\u5BB9\u6613\u6536\u7740\uFF0C\u6216\u4E60\u60EF\u7528\u8FC7\u5EA6\u4ED8\u51FA\u6765\u6362\u5B89\u5168\u611F\u3002",
      practice: "\u628A\u4E00\u6B21\u300C\u66FF\u5BF9\u65B9\u505A\u4E8B\u300D\u6362\u6210\u4E00\u6B21\u300C\u4E00\u8D77\u8F7B\u677E\u505A\u70B9\u4EC0\u4E48\u300D\u3002"
    },
    "jupiter:mercury:trine": {
      energy: "\u7EC6\u8282\u601D\u8003\u4E0E\u5927\u65B9\u5411\u89C6\u91CE\u76F8\u5F97\u76CA\u5F70\uFF0C\u8BB2\u5F97\u6E05\u903B\u8F91\u4E5F\u753B\u5F97\u51FA\u84DD\u56FE\u3002",
      life: "\u5B66\u65B0\u4E1C\u897F\u5FEB\uFF0C\u505A\u65B9\u6848\u6216\u8BB2\u8BFE\u65F6\u522B\u4EBA\u5F88\u5BB9\u6613\u8DDF\u4E0A\u4F60\u7684\u601D\u8DEF\u3002",
      practice: "\u628A\u5927\u60F3\u6CD5\u6574\u7406\u6210\u4E09\u9875\u63D0\u7EB2\uFF0C\u7EA6\u4E2A\u540C\u9891\u7684\u4EBA\u78B0\u649E\u4E00\u4E0B\u3002"
    },
    "jupiter:mars:conjunction": {
      energy: "\u884C\u52A8\u4E0E\u4FE1\u5FF5\u4E92\u76F8\u70B9\u706B\uFF0C\u8BA4\u51C6\u65B9\u5411\u5C31\u6562\u5F80\u524D\u51B2\u3002",
      life: "\u5F00\u62D3\u80FD\u529B\u5F3A\u3001\u9B44\u529B\u8DB3\uFF0C\u6709\u65F6\u592A\u4E50\u89C2\u800C\u4F4E\u4F30\u4E86\u6210\u672C\u3002",
      practice: "\u5168\u901F\u63A8\u8FDB\u524D\u7559\u534A\u5C0F\u65F6\u5199\u4E00\u4EFD\u300C\u6700\u574F\u60C5\u51B5\u9884\u6848\u300D\u3002"
    },
    "jupiter:mars:trine": {
      energy: "\u52C7\u6C14\u4E0E\u673A\u9047\u914D\u5408\u987A\u7545\uFF0C\u6562\u95EF\u7684\u540C\u65F6\u4E5F\u5BB9\u6613\u8E29\u51C6\u8282\u62CD\u3002",
      life: "\u884C\u52A8\u529B\u65FA\u3001\u6297\u538B\u6062\u590D\u5FEB\uFF0C\u9002\u5408\u5F00\u62D3\u65B0\u9886\u57DF\u6216\u542F\u52A8\u65B0\u9879\u76EE\u3002",
      practice: "\u4E3B\u52A8\u8FC8\u51FA\u4E00\u6B65\u72B9\u8C6B\u5F88\u4E45\u7684\u8DE8\u754C\u5C1D\u8BD5\uFF0C\u597D\u8FD0\u559C\u6B22\u63A5\u52C7\u6562\u7684\u4EBA\u3002"
    },
    "moon:pluto:conjunction": {
      energy: "\u60C5\u7EEA\u611F\u53D7\u5E26\u6709\u5F3A\u7A7F\u900F\u529B\uFF0C\u7231\u6068\u90FD\u5F88\u6DF1\uFF0C\u5F88\u96BE\u771F\u6B63\u6577\u884D\u3002",
      life: "\u80FD\u654F\u9510\u5BDF\u89C9\u522B\u4EBA\u6CA1\u8BF4\u51FA\u53E3\u7684\u60C5\u7EEA\uFF0C\u4E5F\u5BB9\u6613\u56E0\u5C0F\u4E8B\u60F3\u5F97\u5F88\u6DF1\u3002",
      practice: "\u5BDF\u89C9\u81EA\u5DF1\u53CD\u590D\u63E3\u6D4B\u65F6\uFF0C\u76F4\u63A5\u95EE\u4E00\u4E2A\u5177\u4F53\u95EE\u9898\uFF0C\u522B\u9760\u8111\u8865\u3002"
    },
    "pluto:venus:conjunction": {
      energy: "\u7231\u4E0D\u662F\u6DE1\u6DE1\u7684\u559C\u6B22\uFF0C\u800C\u662F\u6DF1\u5EA6\u6295\u5165\u4E0E\u7075\u9B42\u7EA7\u5438\u5F15\u3002",
      life: "\u611F\u60C5\u91CC\u5168\u60C5\u6295\u5165\u3001\u5360\u6709\u6B32\u4E5F\u5F3A\uFF0C\u5F88\u96BE\u63A5\u53D7\u534A\u9014\u800C\u5E9F\u7684\u66A7\u6627\u3002",
      practice: "\u628A\u638C\u63A7\u6B32\u6362\u6210\u4E00\u6B21\u5766\u8BDA\u5BF9\u8BDD\uFF0C\u804A\u804A\u5F7C\u6B64\u6700\u5BB3\u6015\u4EC0\u4E48\u3002"
    },
    "mars:sun:conjunction": {
      energy: "\u81EA\u6211\u65B9\u5411\u4E0E\u884C\u52A8\u529B\u8D34\u5F97\u5F88\u7D27\uFF0C\u60F3\u5230\u5C31\u5E72\u662F\u4F60\u7684\u6807\u5FD7\u3002",
      life: "\u63A8\u8FDB\u4E8B\u60C5\u96F7\u5389\u98CE\u884C\uFF0C\u4E0D\u559C\u6B22\u7B49\u4EBA\uFF0C\u4F46\u7D2F\u4E86\u5BB9\u6613\u786C\u51B2\u3002",
      practice: "\u6BCF\u5929\u5F00\u5DE5\u524D\u9009\u51FA\u552F\u4E00\u4E00\u4EF6\u6700\u91CD\u8981\u7684\u4E8B\u5148\u505A\u5B8C\u3002"
    },
    "mars:sun:trine": {
      energy: "\u610F\u5FD7\u4E0E\u4F53\u80FD\u914D\u5408\u9ED8\u5951\uFF0C\u4F60\u7684\u70ED\u60C5\u5F88\u5BB9\u6613\u611F\u67D3\u522B\u4EBA\u3002",
      life: "\u505A\u4E8B\u6709\u51B2\u52B2\u4E5F\u6709\u8010\u529B\uFF0C\u9047\u5230\u4EC0\u4E48\u65B0\u4EFB\u52A1\u90FD\u6562\u7B2C\u4E00\u4E2A\u4E0A\u3002",
      practice: "\u7528\u8FD9\u80A1\u987A\u52B2\u5F00\u542F\u4E00\u9879\u65B0\u8FD0\u52A8\u6216\u63A8\u8FDB\u6401\u7F6E\u7684\u5065\u8EAB\u8BA1\u5212\u3002"
    },
    "mars:sun:square": {
      energy: "\u81EA\u6211\u610F\u5FD7\u4E0E\u884C\u52A8\u51B2\u52A8\u4E92\u76F8\u9876\u725B\uFF0C\u8D8A\u6025\u8D8A\u60F3\u8BC1\u660E\u81EA\u5DF1\u3002",
      life: "\u5BB9\u6613\u56E0\u4E3A\u4E00\u53E5\u8BDD\u4E0D\u670D\u6C14\u5C31\u786C\u78B0\u786C\uFF0C\u4E8B\u540E\u53C8\u89C9\u5F97\u6CA1\u5FC5\u8981\u3002",
      practice: "\u60F3\u4E89\u8F93\u8D62\u65F6\u5148\u79BB\u5F00\u73B0\u573A\u4E94\u5206\u949F\uFF0C\u95EE\u81EA\u5DF1\u662F\u4E89\u4E8B\u8FD8\u662F\u4E89\u6C14\u3002"
    },
    "neptune:sun:conjunction": {
      energy: "\u81EA\u6211\u8FB9\u754C\u50CF\u6C34\u4E00\u6837\u67D4\u8F6F\uFF0C\u60F3\u8C61\u529B\u4E0E\u5171\u60C5\u529B\u662F\u4F60\u7684\u5929\u8D4B\u5E95\u8272\u3002",
      life: "\u827A\u672F\u611F\u53D7\u529B\u5F88\u5F3A\uFF0C\u4E5F\u5BB9\u6613\u53D7\u5468\u56F4\u4EBA\u5F71\u54CD\u800C\u5FD8\u4E86\u81EA\u5DF1\u8981\u4EC0\u4E48\u3002",
      practice: "\u6BCF\u5929\u7559\u5341\u5206\u949F\u72EC\u5904\u4E0D\u78B0\u624B\u673A\uFF0C\u53EA\u542C\u81EA\u5DF1\u5FC3\u91CC\u771F\u6B63\u7684\u5FF5\u5934\u3002"
    },
    "neptune:sun:square": {
      energy: "\u7406\u60F3\u5316\u7684\u753B\u9762\u4E0E\u73B0\u5B9E\u8F68\u9053\u6709\u843D\u5DEE\uFF0C\u5BB9\u6613\u5728\u8FF7\u96FE\u91CC\u627E\u65B9\u5411\u3002",
      life: "\u6709\u65F6\u628A\u67D0\u4E2A\u4EBA\u6216\u673A\u4F1A\u60F3\u5F97\u8FC7\u4E8E\u7F8E\u597D\uFF0C\u843D\u5730\u540E\u7565\u611F\u5931\u843D\u3002",
      practice: "\u505A\u5224\u65AD\u524D\u627E\u4E00\u4F4D\u73B0\u5B9E\u6D3E\u670B\u53CB\u804A\u804A\uFF0C\u8BA9\u76F4\u89C9\u591A\u4E00\u4E2A\u6821\u51C6\u70B9\u3002"
    },
    "sun:uranus:conjunction": {
      energy: "\u72EC\u7ACB\u4E0E\u6C42\u53D8\u7684\u7535\u6D41\u85CF\u5728\u6838\u5FC3\u91CC\uFF0C\u4F60\u5F88\u65E9\u5C31\u77E5\u9053\u81EA\u5DF1\u8DDF\u522B\u4EBA\u4E0D\u4E00\u6837\u3002",
      life: "\u8BA8\u538C\u88AB\u6309\u90E8\u5C31\u73ED\u5730\u7BA1\u7740\uFF0C\u7075\u5149\u4E00\u95EA\u65F6\u6548\u7387\u60CA\u4EBA\uFF0C\u817B\u4E86\u5C31\u60F3\u63A8\u7FFB\u3002",
      practice: "\u628A\u6700\u53CD\u5E38\u7684\u90A3\u4E2A\u60F3\u6CD5\u8BB0\u4E0B\u6765\uFF0C\u7ED9\u5B83\u627E\u4E00\u5C0F\u5757\u8BD5\u9A8C\u7530\u3002"
    },
    "sun:uranus:trine": {
      energy: "\u521B\u65B0\u4E0E\u81EA\u6211\u8282\u594F\u5929\u7136\u540C\u9891\uFF0C\u4F60\u7684\u72EC\u7279\u4E0D\u9700\u8981\u523B\u610F\u53CD\u53DB\u3002",
      life: "\u770B\u95EE\u9898\u89D2\u5EA6\u6E05\u5947\uFF0C\u5E38\u80FD\u60F3\u5230\u522B\u4EBA\u6CA1\u60F3\u5230\u7684\u5DE7\u529E\u6CD5\u3002",
      practice: "\u628A\u4E00\u4E2A\u65E5\u5E38\u6D41\u7A0B\u6362\u4E00\u79CD\u505A\u6CD5\uFF0C\u770B\u770B\u80FD\u4E0D\u80FD\u7701\u4E0B\u4E00\u534A\u529B\u6C14\u3002"
    },
    "moon:neptune:conjunction": {
      energy: "\u611F\u53D7\u50CF\u6D77\u7EF5\u5438\u6C34\uFF0C\u60C5\u7EEA\u4E0E\u76F4\u89C9\u7EC6\u817B\u5230\u80FD\u542C\u89C1\u7A7A\u6C14\u7684\u53D8\u5316\u3002",
      life: "\u770B\u5C55\u542C\u6B4C\u5BB9\u6613\u88AB\u6DF1\u6DF1\u6253\u52A8\uFF0C\u4EBA\u591A\u5608\u6742\u65F6\u4E5F\u66F4\u5BB9\u6613\u89C9\u5F97\u7D2F\u3002",
      practice: "\u4ECE\u70ED\u95F9\u573A\u5408\u62BD\u8EAB\u5341\u5206\u949F\uFF0C\u7ED9\u60C5\u7EEA\u627E\u4E2A\u5B89\u9759\u6392\u6C34\u7684\u51FA\u53E3\u3002"
    },
    "moon:neptune:trine": {
      energy: "\u5171\u60C5\u4E0E\u60F3\u8C61\u6E29\u67D4\u5171\u632F\uFF0C\u4F60\u6709\u4E00\u79CD\u629A\u6170\u4EBA\u5FC3\u7684\u67D4\u8F6F\u529B\u91CF\u3002",
      life: "\u670B\u53CB\u6709\u5FC3\u4E8B\u603B\u7231\u627E\u4F60\u804A\uFF0C\u4F60\u61C2\u600E\u4E48\u8BA9\u4EBA\u6162\u6162\u653E\u677E\u4E0B\u6765\u3002",
      practice: "\u628A\u8FD9\u4EFD\u611F\u53D7\u529B\u5199\u8FDB\u65E5\u8BB0\u3001\u753B\u6210\u6D82\u9E26\uFF0C\u7ED9\u81EA\u5DF1\u7559\u4E00\u4EFD\u521B\u4F5C\u8BB0\u5F55\u3002"
    },
    "moon:pluto:square": {
      energy: "\u60C5\u7EEA\u6DF1\u5904\u6709\u80A1\u7FFB\u6D8C\u7684\u529B\u91CF\uFF0C\u5B89\u5168\u611F\u5E38\u5E38\u7ECF\u5386\u7834\u65E7\u7ACB\u65B0\u3002",
      life: "\u5BF9\u5728\u610F\u7684\u4EBA\u6216\u4E8B\u5F88\u6267\u7740\uFF0C\u8D8A\u6015\u5931\u53BB\u8D8A\u5BB9\u6613\u6293\u5F97\u7D27\u3002",
      practice: "\u611F\u5230\u4E0D\u5B89\u65F6\u5148\u505A\u4E09\u6B21\u6DF1\u547C\u5438\uFF0C\u628A\u6CE8\u610F\u529B\u62C9\u56DE\u5F53\u4E0B\u8EAB\u4F53\u7684\u611F\u53D7\u3002"
    },
    "pluto:sun:conjunction": {
      energy: "\u610F\u5FD7\u6DF1\u6C89\u800C\u6709\u97E7\u6027\uFF0C\u4F60\u7ECF\u5386\u8FC7\u5185\u5728\u8715\u53D8\u5C31\u4E0D\u5BB9\u6613\u88AB\u8868\u8C61\u5413\u5012\u3002",
      life: "\u770B\u4EBA\u770B\u4E8B\u5F88\u900F\uFF0C\u4E13\u6CE8\u65F6\u7206\u53D1\u529B\u60CA\u4EBA\uFF0C\u4E0D\u8F7B\u6613\u4EAE\u5E95\u724C\u3002",
      practice: "\u628A\u8FD9\u4EFD\u4E13\u6CE8\u6295\u5165\u4E00\u4EF6\u503C\u5F97\u957F\u671F\u6DF1\u8015\u7684\u6838\u5FC3\u6280\u80FD\u4E0A\u3002"
    },
    "jupiter:moon:trine": {
      energy: "\u60C5\u7EEA\u6062\u590D\u529B\u4E0E\u4E50\u89C2\u5E95\u8272\u76F8\u8FDE\uFF0C\u5929\u584C\u4E0B\u6765\u4F60\u5148\u4FE1\u4F1A\u6709\u51FA\u8DEF\u3002",
      life: "\u4F60\u5929\u751F\u4F1A\u54C4\u81EA\u5DF1\u5F00\u5FC3\uFF0C\u4E5F\u5BB9\u6613\u56E0\u4E3A\u5FC3\u5927\u800C\u5FD8\u8BB0\u7EC6\u679D\u672B\u8282\u3002",
      practice: "\u7528\u8FD9\u4EFD\u597D\u5FC3\u60C5\u4E3B\u52A8\u5B89\u6170\u4E00\u4F4D\u6700\u8FD1\u72B6\u6001\u4F4E\u8FF7\u7684\u670B\u53CB\u3002"
    },
    "jupiter:moon:conjunction": {
      energy: "\u60C5\u7EEA\u80FD\u91CF\u4E30\u6C9B\u800C\u6177\u6168\uFF0C\u4F60\u5F88\u5BB9\u6613\u5728\u70ED\u95F9\u548C\u5206\u4EAB\u91CC\u611F\u5230\u5E78\u798F\u3002",
      life: "\u5F00\u5FC3\u65F6\u60F3\u628A\u597D\u4E1C\u897F\u5206\u7ED9\u6240\u6709\u4EBA\uFF0C\u60C5\u7EEA\u9AD8\u6DA8\u65F6\u4E5F\u5BB9\u6613\u5403\u591A\u4E70\u591A\u3002",
      practice: "\u60C5\u7EEA\u4E0A\u5934\u60F3\u4E70\u5927\u4EF6\u65F6\u5148\u653E\u8FDB\u8D2D\u7269\u8F66\u667E\u4E00\u665A\u518D\u51B3\u5B9A\u3002"
    },
    "jupiter:saturn:trine": {
      energy: "\u6269\u5F20\u4E0E\u6536\u655B\u914D\u5408\u5F97\u5B9C\uFF0C\u4F60\u80FD\u5728\u7406\u60F3\u4E0E\u9884\u7B97\u4E4B\u95F4\u627E\u5230\u652F\u70B9\u3002",
      life: "\u505A\u4E8B\u65E2\u6709\u8FDC\u89C1\u53C8\u61C2\u5F97\u7B97\u8D26\uFF0C\u957F\u671F\u89C4\u5212\u843D\u5730\u80FD\u529B\u8BA9\u4EBA\u653E\u5FC3\u3002",
      practice: "\u4E3A\u4E00\u4E2A\u534A\u5E74\u76EE\u6807\u5199\u4E0B\u300C\u6295\u5165\u4E0A\u9650\u300D\u4E0E\u300C\u91CC\u7A0B\u7891\u300D\uFF0C\u7A33\u7A33\u63A8\u8FDB\u3002"
    },
    "mercury:saturn:conjunction": {
      energy: "\u601D\u7EF4\u6C89\u7A33\u4E25\u8C28\uFF0C\u6BCF\u53E5\u8BDD\u51FA\u53E3\u524D\u90FD\u4E60\u60EF\u5148\u5728\u8111\u91CC\u8FC7\u4E00\u904D\u903B\u8F91\u3002",
      life: "\u505A\u7814\u7A76\u3001\u5199\u65B9\u6848\u5F88\u624E\u5B9E\uFF0C\u4F46\u53D1\u8868\u89C2\u70B9\u524D\u5BB9\u6613\u60F3\u592A\u591A\u6015\u51FA\u9519\u3002",
      practice: "\u5728\u7FA4\u91CC\u5148\u53D1\u4E00\u6761\u7B80\u77ED\u60F3\u6CD5\uFF0C\u4E0D\u7B49\u5B83\u6253\u78E8\u5230\u5341\u5168\u5341\u7F8E\u3002"
    },
    "mercury:neptune:conjunction": {
      energy: "\u601D\u7EF4\u81EA\u5E26\u8BD7\u610F\u4E0E\u753B\u9762\u611F\uFF0C\u76F4\u89C9\u5E38\u5E38\u8DD1\u5728\u903B\u8F91\u524D\u9762\u3002",
      life: "\u8BB2\u6545\u4E8B\u3001\u505A\u89C6\u89C9\u6216\u5199\u6587\u6848\u5F88\u6709\u611F\u67D3\u529B\uFF0C\u5904\u7406\u67AF\u71E5\u6570\u5B57\u9700\u591A\u6838\u5BF9\u3002",
      practice: "\u91CD\u8981\u6570\u5B57\u4E0E\u65E5\u671F\u5199\u4E0B\u6765\u6838\u5BF9\u4E24\u904D\uFF0C\u8BA9\u7075\u611F\u843D\u5F97\u66F4\u7A33\u3002"
    },
    "mercury:uranus:trine": {
      energy: "\u8111\u5B50\u50CF\u63A5\u4E0A\u4E86\u5929\u7EBF\uFF0C\u8DE8\u754C\u8054\u60F3\u4E0E\u521B\u65B0\u70B9\u5B50\u6765\u5F97\u53C8\u5FEB\u53C8\u51C6\u3002",
      life: "\u5BF9\u65B0\u5DE5\u5177\u65B0\u6280\u672F\u4E0A\u624B\u5FEB\uFF0C\u522B\u4EBA\u5361\u4F4F\u7684\u6B7B\u7ED3\u4F60\u5E38\u80FD\u6362\u4E2A\u89D2\u5EA6\u89E3\u5F00\u3002",
      practice: "\u628A\u6700\u8FD1\u53CD\u590D\u505A\u7684\u4E00\u4EF6\u91CD\u590D\u5DE5\u4F5C\u8BD5\u7740\u7528\u65B0\u5DE5\u5177\u7B80\u5316\u4E00\u4E0B\u3002"
    }
  };
  var THEME_SHORT = {
    sun: "\u6838\u5FC3\u65B9\u5411",
    moon: "\u60C5\u7EEA\u5E95\u8272",
    mercury: "\u601D\u7EF4\u8868\u8FBE",
    venus: "\u5BA1\u7F8E\u504F\u597D",
    mars: "\u884C\u52A8\u51B2\u52B2",
    jupiter: "\u6269\u5F20\u4FE1\u5FF5",
    saturn: "\u89C4\u5219\u8D23\u4EFB",
    uranus: "\u6539\u53D8\u51B2\u52A8",
    neptune: "\u76F4\u89C9\u60F3\u8C61",
    pluto: "\u6DF1\u5C42\u610F\u5FD7"
  };
  var ENERGY_CONJ = [
    (a, b, ta, tb, aspCn) => `${a}\u7684${ta}\u4E0E${b}\u7684${tb}\u56E0${aspCn}\u53E0\u5728\u4E00\u8D77\uFF0C\u4E24\u80A1\u529B\u91CF\u5728\u4E92\u52A8\u91CC\u76F8\u4E92\u653E\u5927\u3002`,
    (a, b, ta, tb, aspCn) => `${aspCn}\u628A${a}\u4E0E${b}\u7ED1\u5F97\u5F88\u7D27\uFF0C\u4F60\u7684${ta}\u4E00\u51FA\u573A\u5C31\u81EA\u5E26${tb}\u7684\u5E95\u8272\u3002`,
    (a, b, _ta, tb, aspCn) => `${a}\u4E0E${b}\u5F62\u6210${aspCn}\uFF0C${tb}\u88AB\u8C03\u52A8\u8D77\u6765\u7684\u9891\u7387\u975E\u5E38\u9AD8\u3002`,
    (a, b, ta, tb, aspCn) => `${ta}\u4E0E${tb}\u901A\u8FC7${aspCn}\u7194\u6210\u4E00\u56E2\uFF0C\u6784\u6210\u4F60\u6027\u683C\u91CC\u5F88\u9C9C\u660E\u7684\u4E00\u7EC4\u5E95\u8272\u3002`,
    (a, b, _ta, tb, aspCn) => `${a}\u5E26\u7740${b}\u7684\u80FD\u91CF\u5171\u632F\uFF08${aspCn}\uFF09\uFF0C\u8BA9${tb}\u7684\u8868\u8FBE\u53D8\u5F97\u66F4\u76F4\u63A5\u3002`,
    (a, b, ta, tb, aspCn) => `${aspCn}\u8BA9${a}\u7684${ta}\u4E0E${b}\u7684${tb}\u540C\u9891\u53D1\u58F0\uFF0C\u50CF\u4E24\u6839\u62E7\u5728\u4E00\u8D77\u7684\u5F26\u3002`
  ];
  var ENERGY_SOFT = [
    (a, b, ta, tb, aspCn) => `${a}\u7684${ta}\u4E0E${b}\u7684${tb}\u5448${aspCn}\uFF0C\u4E24\u80A1\u529B\u91CF\u914D\u5408\u8D77\u6765\u7701\u529B\u53C8\u987A\u624B\u3002`,
    (a, b, ta, _tb, aspCn) => `${aspCn}\u8FDE\u63A5\u8D77${a}\u4E0E${b}\uFF0C\u8BA9${ta}\u591A\u4E86\u4E00\u4E2A\u81EA\u7136\u7684\u5E2E\u624B\u3002`,
    (a, b, ta, tb, aspCn) => `${ta}\u4E0E${tb}\u501F${aspCn}\u987A\u7545\u8854\u63A5\uFF0C\u6784\u6210\u4F60\u6027\u683C\u91CC\u7684\u4E00\u7EC4\u5185\u5728\u52A9\u529B\u3002`,
    (a, b, _ta, tb, aspCn) => `${a}\u4E0E${b}\u5448${aspCn}\uFF0C${tb}\u603B\u80FD\u5728\u4F60\u9700\u8981\u65F6\u642D\u4E00\u628A\u624B\u3002`,
    (a, b, ta, tb, aspCn) => `${aspCn}\u628A${a}\u7684${ta}\u4E0E${b}\u7684${tb}\u7F16\u5728\u4E00\u8D77\uFF0C\u50CF\u4E24\u6839\u5BB9\u6613\u5171\u9E23\u7684\u5F26\u3002`,
    (a, b, ta, tb, aspCn) => `\u6709\u4E86${aspCn}\u7684\u6865\u63A5\uFF0C${a}\u7684${ta}\u4E0E${b}\u7684${tb}\u5F88\u5C11\u4E92\u76F8\u5361\u58F3\u3002`
  ];
  var ENERGY_HARD = [
    (a, b, ta, tb, aspCn) => `${a}\u7684${ta}\u4E0E${b}\u7684${tb}\u56E0${aspCn}\u4E92\u76F8\u62C9\u626F\uFF0C\u4E24\u8FB9\u90FD\u60F3\u5360\u4E0A\u98CE\u3002`,
    (a, b, ta, _tb, aspCn) => `${aspCn}\u8BA9${a}\u4E0E${b}\u6B63\u9762\u8F83\u52B2\uFF0C\u4F60\u7684${ta}\u5E38\u88AB\u53E6\u4E00\u80A1\u529B\u91CF\u62FD\u4F4F\u3002`,
    (a, b, ta, tb, aspCn) => `${ta}\u4E0E${tb}\u5728${aspCn}\u91CC\u9876\u5728\u4E00\u8D77\uFF0C\u5F20\u529B\u4E00\u4E0A\u6765\u4E24\u8FB9\u90FD\u4E0D\u80AF\u5148\u9000\u3002`,
    (a, b, _ta, tb, aspCn) => `${a}\u548C${b}\u88AB${aspCn}\u62C9\u5411\u4E24\u7AEF\uFF0C${tb}\u8D8A\u7528\u529B\u8D8A\u5BB9\u6613\u89E6\u53D1\u53CD\u5F39\u3002`,
    (a, b, ta, tb, aspCn) => `${aspCn}\u8BA9${a}\u7684${ta}\u649E\u4E0A${b}\u7684${tb}\uFF0C\u7D27\u7EF7\u611F\u5F80\u5F80\u5148\u4ECE\u7EC6\u8282\u5192\u51FA\u6765\u3002`,
    (a, b, ta, tb, aspCn) => `${a}\u4E0E${b}\u9694\u7740${aspCn}\u5BF9\u5CD9\uFF0C${ta}\u548C${tb}\u5F88\u96BE\u540C\u65F6\u88AB\u6EE1\u8DB3\u3002`
  ];
  var LIFE_SOFT = [
    (a, b, c) => `\u5728${c}\u7684\u4F5C\u7528\u4E0B\uFF0C${a}\u548C${b}\u5F7C\u6B64\u642D\u53F0\uFF0C\u72B6\u6001\u597D\u65F6\u6548\u7387\u7FFB\u500D\uFF0C\u5FD9\u8D77\u6765\u4E5F\u8BB0\u5F97\u4E92\u76F8\u7559\u4F59\u5730\u3002`,
    (a, b, c) => `${a}\u4E0E${b}\u56E0${c}\u5F7C\u6B64\u7275\u52A8\uFF0C\u65C1\u4EBA\u770B\u4F60\u67D0\u4E00\u9762\u5F88\u7A81\u51FA\uFF0C\u80CC\u540E\u662F\u8FD9\u4E24\u80A1\u529B\u91CF\u5728\u8F6E\u6D41\u914D\u5408\u3002`,
    (a, b, c) => `\u8FD9\u7EC4${c}\u8BA9${a}\u548C${b}\u63A5\u5F97\u4E0A\u8BDD\uFF0C\u987A\u624B\u65F6\u76F8\u5F97\u76CA\u5F70\uFF0C\u677E\u61C8\u65F6\u4E5F\u5BB9\u6613\u60EF\u6027\u5077\u61D2\u3002`,
    (a, b, c) => `\u9047\u5230\u65B0\u4E8B\u60C5\u65F6\uFF0C\u5E26\u7740${c}\u8282\u594F\u7684${a}\u4F1A\u5148\u53BB\u62C9${b}\u4E00\u8D77\u60F3\u529E\u6CD5\uFF0C\u914D\u5408\u8D77\u6765\u6BD4\u5355\u5E72\u7701\u529B\u3002`,
    (a, b, c) => `${a}\u7684\u8282\u594F\u91CC\u878D\u5165\u4E86${b}\u7684${c}\u9891\u7387\uFF0C\u4F60\u5F88\u5C11\u53EA\u7528\u4E00\u79CD\u5355\u4E00\u65B9\u5F0F\u53BB\u5E94\u5BF9\u4E16\u754C\u3002`,
    (a, b, c) => `${c}\u8BA9${a}\u4E0E${b}\u6210\u4E3A\u4E00\u5BF9\u597D\u642D\u6863\uFF1A\u5E73\u65E5\u4E92\u76F8\u8865\u77ED\u677F\uFF0C\u5173\u952E\u65F6\u5019\u4E5F\u80FD\u4E00\u8D77\u9876\u4F4F\u4E8B\u3002`
  ];
  var LIFE_HARD = [
    (a, b, c) => `${a}\u4E0E${b}\u88AB${c}\u62C9\u6210\u4E24\u80A1\u52B2\uFF0C\u538B\u529B\u5927\u65F6\u6700\u5BB9\u6613\u5728\u4E24\u5934\u517C\u987E\u4E4B\u95F4\u6765\u56DE\u8F83\u52B2\u3002`,
    (a, b, c) => `\u8FD9\u7EC4${c}\u8BA9${a}\u548C${b}\u65F6\u5E38\u95F9\u522B\u626D\uFF0C\u8D8A\u5728\u610F\u7684\u4E8B\u8D8A\u5BB9\u6613\u56E0\u4E3A\u7740\u6025\u800C\u7528\u529B\u8FC7\u731B\u3002`,
    (a, b, c) => `\u5E26\u7740${c}\u5F20\u529B\u65F6\uFF0C${a}\u5F80\u524D\u63A8\u3001${b}\u5F80\u540E\u62FD\uFF0C\u505A\u51B3\u5B9A\u524D\u4F60\u5E38\u8981\u8DDF\u81EA\u5DF1\u5148\u8C08\u4E00\u8F6E\u3002`,
    (a, b, c) => `${a}\u4E00\u7740\u6025\u5C31\u5BB9\u6613\u649E\u4E0A${b}\u7684\u987E\u8651\uFF0C${c}\u8BA9\u4F60\u5728\u7D27\u7EF7\u4E4B\u540E\u9700\u8981\u523B\u610F\u505C\u4E0B\u6765\u7F13\u4E00\u7F13\u3002`,
    (a, b, c) => `\u5916\u5934\u4E00\u6709\u98CE\u5439\u8349\u52A8\uFF0C${c}\u91CC\u7684${a}\u548C${b}\u5C31\u4F1A\u540C\u65F6\u88AB\u89E6\u53D1\uFF0C\u4F60\u7684\u53CD\u5E94\u6BD4\u65C1\u4EBA\u66F4\u5F3A\u70C8\u3002`,
    (a, b, c) => `${a}\u548C${b}\u5728${c}\u91CC\u5404\u4E0D\u76F8\u8BA9\uFF0C\u75B2\u60EB\u7684\u65F6\u5019\u5C0F\u4E8B\u4E5F\u5BB9\u6613\u9876\u6210\u5FC3\u91CC\u8FC7\u4E0D\u53BB\u7684\u4E00\u9053\u574E\u3002`
  ];
  var PRACTICE_SOFT = [
    (a, b, c) => `\u987A\u7740\u8FD9\u7EC4${c}\u7684\u987A\u7545\u52B2\uFF0C\u6BCF\u5929\u7ED9${a}\u5341\u5206\u949F\u3001\u7ED9${b}\u5341\u5206\u949F\uFF0C\u628A\u4E24\u4EF6\u559C\u6B22\u7684\u4E8B\u8FDE\u8D77\u6765\u505A\u3002`,
    (a, b, c) => `\u501F\u7740\u8FD9\u7EC4${c}\u7684\u52A9\u529B\uFF0C\u672C\u5468\u627E\u4E00\u4EF6\u540C\u65F6\u7528\u4E0A${a}\u548C${b}\u7684\u5C0F\u4E8B\u505A\u4E00\u6B21\uFF0C\u8BB0\u4E0B\u54EA\u4E00\u6B65\u6700\u7701\u529B\u3002`,
    (a, b, c) => `\u8D81\u7740${a}\u4E0E${b}\u5448${c}\u7684\u987A\u624B\u611F\uFF0C\u628A\u4F60\u6700\u62FF\u624B\u7684\u90A3\u9879\u672C\u4E8B\u4E3B\u52A8\u6559\u7ED9\u4E00\u4E2A\u65B0\u624B\u670B\u53CB\u3002`,
    (a, b, c) => `\u7ED9${a}\u4E0E${b}\u5404\u7559\u4E00\u6BB5\u4E0D\u88AB\u6253\u6270\u7684\u4E13\u5C5E\u65F6\u95F4\uFF0C\u8BA9\u8FD9\u4EFD${c}\u7684\u9ED8\u5951\u6709\u5730\u65B9\u751F\u957F\u3002`,
    (a, b, c) => `\u987A\u7740${c}\u7684\u8282\u594F\u7559\u610F\u672C\u5468${a}\u548C${b}\u914D\u5408\u5F97\u597D\u7684\u77AC\u95F4\uFF0C\u628A\u505A\u6CD5\u8BB0\u4E0B\u6765\u53D8\u6210\u56FA\u5B9A\u65B9\u6CD5\u3002`,
    (a, b, c) => `\u501F${c}\u7684\u987A\u7545\u52B2\u9080\u8BF7\u4E00\u4F4D\u4FE1\u4EFB\u7684\u4EBA\u642D\u6863\u505A\u4EF6\u5C0F\u4E8B\uFF0C\u7EC3\u4E60\u8BA9${a}\u548C${b}\u90FD\u4E0D\u5FC5\u72EC\u81EA\u786C\u6491\u3002`
  ];
  var PRACTICE_HARD = [
    (a, b, c) => `\u5F53${a}\u548C${b}\u56E0\u8FD9\u7EC4${c}\u4E92\u76F8\u9876\u649E\u65F6\uFF0C\u5148\u505A 3 \u5206\u949F\u6DF1\u547C\u5438\uFF0C\u518D\u56DE\u90A3\u6761\u8BA9\u4F60\u4E0A\u5934\u7684\u6D88\u606F\u3002`,
    (a, b, c) => `\u9762\u5BF9${c}\u7684\u62C9\u626F\u5199\u4E00\u5F20\u53CC\u680F\u4FBF\u7B7E\uFF0C\u5DE6\u8FB9\u5199${a}\u60F3\u8981\u4EC0\u4E48\uFF0C\u53F3\u8FB9\u5199${b}\u5728\u62C5\u5FC3\u4EC0\u4E48\uFF0C\u627E\u4E00\u5904\u8BA9\u6B65\u3002`,
    (a, b, c) => `\u9762\u5BF9${c}\u7684\u7D27\u7EF7\u65F6\u7ED9${b}\u7559\u4E2A\u4E0D\u88AB\u6253\u6270\u7684\u51FA\u53E3\uFF0C\u522B\u8BA9${a}\u4E00\u7740\u6025\u66FF\u5B83\u505A\u6240\u6709\u51B3\u5B9A\u3002`,
    (a, b, c) => `\u628A${c}\u91CC${a}\u548C${b}\u62C9\u626F\u6700\u51F6\u7684\u90A3\u4EF6\u4E8B\u5207\u6210\u4E24\u534A\uFF0C\u4ECA\u5929\u53EA\u5148\u505A\u4E0D\u7528\u8BF4\u670D\u522B\u4EBA\u7684\u90A3\u4E00\u534A\u3002`,
    (a, b, c) => `\u4E0B\u6B21\u53C8\u5361\u5728${c}\u7684${a}\u4E0E${b}\u4E4B\u95F4\u65F6\uFF0C\u8BBE\u4E00\u4E2A 10 \u5206\u949F\u8BA1\u65F6\u5668\uFF0C\u53EA\u505A\u6700\u5C0F\u4E00\u6B65\u6253\u7834\u50F5\u5C40\u3002`,
    (a, b, c) => `\u627E\u4E00\u4F4D\u4E0D\u5728\u5C40\u91CC\u7684\u670B\u53CB\u804A\u804A${c}\u4E2D${a}\u4E0E${b}\u7684\u62C9\u952F\uFF0C\u542C\u65C1\u89C2\u8005\u7684\u89D2\u5EA6\u5E2E\u4F60\u677E\u5F00\u54EA\u4E00\u70B9\u3002`
  ];
  function aspectTriple(source, target, type) {
    const [s, t] = [source, target].sort();
    const specific = SPECIFIC[`${s}:${t}:${type}`];
    if (specific) return specific;
    const pairHashStr = `${s}:${t}`;
    let pairHash = 0;
    for (let i = 0; i < pairHashStr.length; i += 1) pairHash = pairHash * 31 + pairHashStr.charCodeAt(i) >>> 0;
    const hash = `${s}:${t}:${type}`;
    let h = 0;
    for (let i = 0; i < hash.length; i += 1) h = h * 31 + hash.charCodeAt(i) >>> 0;
    const isHard = type === "square" || type === "opposition";
    const energyPool = type === "conjunction" ? ENERGY_CONJ : isHard ? ENERGY_HARD : ENERGY_SOFT;
    const lifePool = isHard ? LIFE_HARD : LIFE_SOFT;
    const energyText = energyPool[h % energyPool.length](PLANET_CN[s], PLANET_CN[t], THEME_SHORT[s], THEME_SHORT[t], ASPECT_CN[type]);
    const lifeCopy = lifePool[(h >>> 3) % lifePool.length](PLANET_CN[s], PLANET_CN[t], ASPECT_CN[type]);
    const typeOffset = type === "conjunction" || type === "square" ? 0 : type === "sextile" || type === "opposition" ? 1 : 2;
    const pool = isHard ? PRACTICE_HARD : PRACTICE_SOFT;
    const practiceCopy = pool[(pairHash + typeOffset) % pool.length](PLANET_CN[s], PLANET_CN[t], ASPECT_CN[type]);
    return { energy: energyText, life: lifeCopy, practice: practiceCopy };
  }

  // packages/destiny-engine/src/astrology/dictionaries/transit-guidance.ts
  var SLOW_PLANETS = /* @__PURE__ */ new Set(["jupiter", "saturn", "uranus", "neptune", "pluto"]);
  var TARGET_FIELD = {
    sun: { theme: "\u6838\u5FC3\u65B9\u5411\u4E0E\u81EA\u6211\u8BA4\u540C", area: "\u957F\u671F\u76EE\u6807\u4E0E\u5916\u5728\u89D2\u8272" },
    moon: { theme: "\u60C5\u7EEA\u5B89\u5168\u611F\u4E0E\u65E5\u5E38\u8282\u5F8B", area: "\u5C45\u4F4F\u73AF\u5883\u4E0E\u4EB2\u5BC6\u5173\u7CFB" },
    mercury: { theme: "\u601D\u8003\u8868\u8FBE\u4E0E\u4FE1\u606F\u6D41\u52A8", area: "\u6C9F\u901A\u534F\u4F5C\u4E0E\u5B66\u4E60\u8BA1\u5212" },
    venus: { theme: "\u5173\u7CFB\u5BA1\u7F8E\u4E0E\u4EF7\u503C\u5224\u65AD", area: "\u5408\u4F5C\u9ED8\u5951\u4E0E\u8D22\u52A1\u914D\u7F6E" },
    mars: { theme: "\u884C\u52A8\u8282\u594F\u4E0E\u7ADE\u4E89\u6B32\u671B", area: "\u6267\u884C\u63A8\u8FDB\u4E0E\u4F53\u80FD\u7BA1\u7406" },
    jupiter: { theme: "\u4FE1\u5FF5\u6269\u5F20\u4E0E\u8D44\u6E90\u4FE1\u5FC3", area: "\u8DE8\u754C\u673A\u4F1A\u4E0E\u957F\u671F\u6295\u5165" },
    saturn: { theme: "\u8D23\u4EFB\u8FB9\u754C\u4E0E\u89C4\u5219\u7ED3\u6784", area: "\u6D41\u7A0B\u7EAA\u5F8B\u4E0E\u627F\u8BFA\u5151\u73B0" },
    uranus: { theme: "\u72EC\u7ACB\u521B\u65B0\u4E0E\u6539\u53D8\u51B2\u52A8", area: "\u56FA\u6709\u4E60\u60EF\u4E0E\u534F\u4F5C\u6A21\u5F0F" },
    neptune: { theme: "\u76F4\u89C9\u60F3\u8C61\u4E0E\u7406\u60F3\u6295\u5C04", area: "\u8FB9\u754C\u610F\u8BC6\u4E0E\u7075\u611F\u8F6C\u5316" },
    pluto: { theme: "\u6DF1\u5C42\u610F\u5FD7\u4E0E\u638C\u63A7\u8BAE\u9898", area: "\u6743\u529B\u5206\u914D\u4E0E\u6DF1\u5EA6\u4FE1\u4EFB" }
  };
  function peakLabel(iso, timeZone) {
    var _a, _b;
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      month: "numeric",
      day: "numeric"
    }).formatToParts(new Date(iso));
    const m = ((_a = parts.find((p) => p.type === "month")) == null ? void 0 : _a.value) || "";
    const d = ((_b = parts.find((p) => p.type === "day")) == null ? void 0 : _b.value) || "";
    return `${Number(m)} \u6708 ${Number(d)} \u65E5`;
  }
  function buildTransitGuidance(transits, timeZone) {
    if (transits.length === 0) return null;
    const first = transits[0];
    const target = TARGET_FIELD[first.natalTarget];
    const transitingCn = PLANET_CN[first.transitingBody];
    const isHard = first.aspect === "square" || first.aspect === "opposition";
    const isSlow = SLOW_PLANETS.has(first.transitingBody);
    const applying = first.phase === "applying";
    const peak = peakLabel(first.peakAt, timeZone);
    let opportunity;
    let caution;
    let action;
    if (isHard) {
      opportunity = `${peak}\u524D\u540E\u9002\u5408\u505A\u51CF\u6CD5\u6821\u51C6\uFF0C\u628A${target.area}\u91CC\u957F\u671F\u542B\u7CCA\u7684\u6807\u51C6\u91CD\u65B0\u8C08\u6E05\u695A\u3002`;
      caution = first.exact ? `\u672C\u5468\u6B63\u503C\u7CBE\u786E\u6210\u76F8\uFF0C${target.theme}\u7684\u7D27\u7EF7\u611F\u6700\u5BB9\u6613\u88AB\u63A8\u5230\u53F0\u524D\uFF0C\u522B\u5728\u60C5\u7EEA\u6700\u6EE1\u7684\u90A3\u51E0\u4E2A\u5C0F\u65F6\u62CD\u677F\u3002` : `\u504F\u5DEE ${first.minOrb.toFixed(2)} \u5EA6\uFF0C\u8D8A\u9760\u8FD1\u7CBE\u786E\u70B9${target.theme}\u7684\u6469\u64E6\u611F\u8D8A\u660E\u663E\uFF0C\u91CD\u8981\u51B3\u5B9A\u591A\u7559\u4E00\u665A\u7F13\u51B2\u3002`;
      action = `\u672C\u5468\u7ED9${target.area}\u5217\u4E00\u4EF6\u6700\u60F3\u63A8\u8FDB\u7684\u4E8B\uFF0C\u53EA\u505A\u5230 80 \u5206\u5148\u4EA4\u51FA\u53BB\uFF0C\u7559\u4E0B\u8C03\u6574\u4F59\u5730\u3002`;
    } else if (first.aspect === "conjunction") {
      opportunity = `${peak}\u524D\u540E${transitingCn}\u70B9\u4EAE${target.theme}\uFF0C\u9002\u5408\u542F\u52A8\u65B0\u8BA1\u5212\u6216\u628A\u6401\u7F6E\u7684\u60F3\u6CD5\u6B63\u5F0F\u6446\u4E0A\u53F0\u9762\u3002`;
      caution = `\u504F\u5DEE ${first.minOrb.toFixed(2)} \u5EA6\u7684\u8FD1\u76F8\u4F4D\u5BB9\u6613\u8BA9\u4EBA\u8FC7\u5EA6\u6295\u5165\uFF0C\u542F\u52A8\u65F6\u4E5F\u540C\u6B65\u60F3\u597D\u6536\u5C3E\u8FB9\u754C\u3002`;
      action = `\u56F4\u7ED5${target.area}\u5199\u4E0B\u672C\u5468\u4E00\u4E2A\u6E05\u6670\u5C0F\u76EE\u6807\uFF0C\u5728 ${peak} \u524D\u5B8C\u6210\u7B2C\u4E00\u4E2A\u53EF\u89C1\u52A8\u4F5C\u3002`;
    } else {
      opportunity = `${peak}\u524D\u540E${transitingCn}\u4E0E\u76EE\u6807\u987A\u7545\u547C\u5E94\uFF0C${target.area}\u5BB9\u6613\u83B7\u5F97\u5916\u90E8\u914D\u5408\uFF0C\u9002\u5408\u4E3B\u52A8\u9080\u7EA6\u3002`;
      caution = `\u504F\u5DEE ${first.minOrb.toFixed(2)} \u5EA6\u7684\u548C\u8C10\u80FD\u91CF\u8212\u670D\u4F46\u6613\u5077\u61D2\uFF0C\u522B\u53EA\u505C\u5728\u53E3\u5934\u804A\u5F97\u5F00\u5FC3\u3002`;
      action = `\u501F\u987A\u6D41\u7A97\u53E3\u628A${target.area}\u91CC\u6700\u987A\u624B\u7684\u4E00\u4EF6\u4E8B\u5F80\u524D\u63A8\u4E00\u6B65\uFF0C\u5E76\u5F53\u573A\u7EA6\u4E0B\u4E00\u4E2A\u8DDF\u8FDB\u65F6\u95F4\u3002`;
    }
    if (!isHard && first.aspect === "sextile") {
      opportunity = `${peak}\u524D\u540E${transitingCn}\u9001\u6765\u8F7B\u91CF\u7EA7\u673A\u4F1A\u7A97\u53E3\uFF0C\u591A\u56DE\u5E94\u4E00\u6761\u6D88\u606F\u5C31\u53EF\u80FD\u6253\u5F00\u65B0\u5C40\u9762\u3002`;
      caution = `\u504F\u5DEE ${first.minOrb.toFixed(2)} \u5EA6\u7684\u5C0F\u76F8\u4F4D\u529B\u91CF\u6E29\u548C\uFF0C\u4E0D\u4E3B\u52A8\u4F38\u624B\u63A5\u5C31\u5BB9\u6613\u6084\u6084\u6E9C\u8FC7\u53BB\u3002`;
      action = `\u4E3B\u52A8\u7ED9\u4E24\u4F4D\u76F8\u5173\u7684\u4EBA\u53D1\u6761\u5177\u4F53\u6D88\u606F\uFF0C\u804A\u804A${target.area}\u6709\u6CA1\u6709\u80FD\u642D\u628A\u624B\u7684\u5730\u65B9\u3002`;
    }
    const phaseNote = applying ? "\u6B63\u8D70\u5411\u672C\u5468\u6700\u7D27\u70B9" : "\u5DF2\u8FC7\u672C\u5468\u6700\u7D27\u70B9";
    const slowNote = isSlow ? "\uFF08\u6162\u884C\u661F\u5E95\u8272\uFF0C\u5F71\u54CD\u5E26\u6709\u6574\u5468\u6301\u7EED\u6027\uFF09" : "";
    const transitNote = `\u884C\u8FD0${transitingCn}\u4E0E\u672C\u547D${PLANET_CN[first.natalTarget]}\u6210${ASPECT_CN[first.aspect]}\uFF0C\u6700\u5C0F\u504F\u5DEE ${first.minOrb.toFixed(2)} \u5EA6\uFF0C${phaseNote}${slowNote}`;
    return { opportunity, caution, action, transitNote };
  }

  // packages/destiny-engine/src/astrology/dictionaries/headlines.ts
  var SUN_MOON_HEADLINES = {
    "fire-fire": "\u5FC3\u91CC\u90A3\u56E2\u706B\u662F\u771F\u7684\uFF0C\u7EC3\u4E60\u628A\u5B83\u6162\u6162\u70E7\uFF0C\u800C\u4E0D\u662F\u4E00\u6B21\u70B9\u4EAE\u5168\u573A\u3002",
    "fire-earth": "\u60F3\u51B2\u7684\u65F6\u5019\u4E5F\u60F3\u8981\u7A33\uFF0C\u7EC3\u4E60\u5728\u884C\u52A8\u524D\u5148\u7ED9\u81EA\u5DF1\u4E09\u79D2\u843D\u5730\u3002",
    "fire-air": "\u7075\u611F\u8DD1\u5F97\u6BD4\u884C\u52A8\u5FEB\uFF0C\u7EC3\u4E60\u5148\u505A\u5B8C\u4E00\u4EF6\u4E8B\uFF0C\u518D\u8FFD\u4E0B\u4E00\u4E2A\u60F3\u6CD5\u3002",
    "fire-water": "\u5916\u8868\u4E00\u76F4\u5411\u524D\u51B2\uFF0C\u5FC3\u91CC\u5176\u5B9E\u5F88\u67D4\u8F6F\uFF0C\u4E24\u79CD\u72B6\u6001\u90FD\u503C\u5F97\u88AB\u5141\u8BB8\u3002",
    "earth-fire": "\u7A33\u662F\u4F60\u7684\u5E95\u8272\uFF0C\u522B\u5FFD\u7565\u5FC3\u91CC\u90A3\u9635\u5FFD\u7136\u60F3\u70E7\u8D77\u6765\u7684\u51B2\u52A8\u3002",
    "earth-earth": "\u4F60\u4E60\u60EF\u628A\u4E00\u5207\u90FD\u625B\u7A33\uFF0C\u7EC3\u4E60\u5076\u5C14\u628A\u91CD\u91CF\u5206\u7ED9\u503C\u5F97\u7684\u4EBA\u3002",
    "earth-air": "\u4E00\u8FB9\u60F3\u843D\u5730\uFF0C\u4E00\u8FB9\u60F3\u900F\u6C14\uFF0C\u8FD9\u4E24\u4E2A\u4F60\u90FD\u9700\u8981\u88AB\u8BA4\u771F\u5BF9\u5F85\u3002",
    "earth-water": "\u4F60\u7528\u7A33\u5B9A\u4FDD\u62A4\u7740\u654F\u611F\uFF0C\u7EC3\u4E60\u628A\u611F\u53D7\u4E5F\u5199\u8FDB\u8BA1\u5212\u91CC\u3002",
    "air-fire": "\u60F3\u6CD5\u8F6C\u5F97\u5FEB\uFF0C\u60C5\u7EEA\u6765\u5F97\u6025\uFF0C\u7EC3\u4E60\u8BA9\u8868\u8FBE\u8DDF\u4E0A\u5FC3\u8DF3\u7684\u901F\u5EA6\u3002",
    "air-earth": "\u8111\u5B50\u91CC\u7684\u60F3\u6CD5\u5F88\u591A\uFF0C\u5FC3\u91CC\u7684\u4E0D\u5B89\u4E5F\u4E0D\u5C11\uFF0C\u7EC3\u4E60\u628A\u804A\u5929\u53D8\u6210\u4F9D\u9760\u3002",
    "air-air": "\u4F60\u6D3B\u5728\u4FE1\u606F\u4E0E\u7075\u611F\u91CC\uFF0C\u7EC3\u4E60\u6BCF\u5929\u7559\u4E00\u6BB5\u4E0D\u88AB\u6253\u6270\u7684\u5B89\u9759\u3002",
    "air-water": "\u7406\u6027\u5206\u6790\u7684\u80CC\u540E\u85CF\u7740\u7EC6\u817B\uFF0C\u7EC3\u4E60\u5148\u8BF4\u611F\u53D7\uFF0C\u518D\u8BB2\u9053\u7406\u3002",
    "water-fire": "\u6E29\u67D4\u7684\u5916\u8868\u4E0B\u6709\u80A1\u5014\u52B2\uFF0C\u7EC3\u4E60\u76F4\u63A5\u8BF4\u51FA\u4F60\u771F\u6B63\u60F3\u8981\u7684\u3002",
    "water-earth": "\u5171\u60C5\u5F88\u5F3A\u53C8\u8981\u6C42\u7A33\uFF0C\u7EC3\u4E60\u5728\u7167\u987E\u522B\u4EBA\u4E4B\u524D\u5148\u7167\u987E\u81EA\u5DF1\u3002",
    "water-air": "\u611F\u53D7\u5F88\u6DF1\uFF0C\u8868\u8FBE\u5F88\u8F7B\uFF0C\u7EC3\u4E60\u628A\u60C5\u7EEA\u7FFB\u8BD1\u6210\u522B\u4EBA\u61C2\u7684\u8BDD\u3002",
    "water-water": "\u4F60\u50CF\u6DF1\u6C34\u4E00\u6837\u611F\u53D7\u4E16\u754C\uFF0C\u7EC3\u4E60\u7ED9\u60C5\u7EEA\u627E\u4E00\u4E2A\u7A33\u5B9A\u7684\u51FA\u53E3\u3002"
  };
  var SUN_ELEMENT_HEADLINES = {
    fire: "\u4F60\u5E26\u7740\u706B\u8C61\u7684\u76F4\u89C9\u884C\u4E8B\uFF0C\u7EC3\u4E60\u7ED9\u70ED\u60C5\u914D\u4E00\u4E2A\u53EF\u4EE5\u843D\u811A\u7684\u8BA1\u5212\u3002",
    earth: "\u4F60\u4E60\u60EF\u7528\u8E0F\u5B9E\u9A8C\u8BC1\u81EA\u5DF1\uFF0C\u7EC3\u4E60\u76F8\u4FE1\u8FC7\u7A0B\uFF0C\u800C\u4E0D\u53EA\u770B\u7ED3\u679C\u3002",
    air: "\u4F60\u9760\u601D\u8003\u7406\u89E3\u4E16\u754C\uFF0C\u7EC3\u4E60\u5076\u5C14\u8BA9\u611F\u53D7\u5148\u4E8E\u5206\u6790\u53D1\u8A00\u3002",
    water: "\u4F60\u51ED\u611F\u53D7\u4E08\u91CF\u4E16\u754C\uFF0C\u7EC3\u4E60\u7ED9\u76F4\u89C9\u4E00\u4E2A\u8BF4\u51FA\u53E3\u7684\u673A\u4F1A\u3002"
  };
  var DOMINANT_MISMATCH_HEADLINES = {
    fire: [
      "\u6C14\u573A\u91CC\u706B\u8C61\u7684\u63A8\u8FDB\u611F\u5F88\u5F3A\uFF0C\u5185\u5FC3\u5374\u53E6\u6709\u4E00\u5957\u8282\u594F\uFF0C\u5141\u8BB8\u4E24\u79CD\u901F\u5EA6\u5E76\u5B58\u3002",
      "\u4F60\u7ED9\u5916\u754C\u7684\u611F\u89C9\u51B2\u52B2\u5341\u8DB3\uFF0C\u72EC\u5904\u65F6\u5374\u5E38\u662F\u53E6\u4E00\u79CD\u5E95\u8272\uFF0C\u8FD9\u5E76\u4E0D\u77DB\u76FE\u3002"
    ],
    earth: [
      "\u522B\u4EBA\u770B\u4F60\u52A1\u5B9E\u800C\u7A33\u5F53\uFF0C\u5FC3\u5E95\u5374\u85CF\u7740\u4E0D\u4E00\u6837\u7684\u6E34\u671B\uFF0C\u4E24\u4EFD\u9700\u8981\u90FD\u7B97\u6570\u3002",
      "\u73B0\u5B9E\u91CC\u4F60\u603B\u5148\u628A\u4E8B\u60C5\u843D\u5730\uFF0C\u5185\u91CC\u90A3\u90E8\u5206\u654F\u611F\u4E5F\u503C\u5F97\u7559\u51FA\u4F4D\u7F6E\u5B89\u653E\u3002"
    ],
    air: [
      "\u4F60\u7528\u601D\u8003\u548C\u8868\u8FBE\u8D70\u5728\u5916\u9762\u7684\u4E16\u754C\uFF0C\u60C5\u7EEA\u8282\u594F\u5374\u66F4\u6162\uFF0C\u7ED9\u81EA\u5DF1\u4E00\u70B9\u7F13\u51B2\u3002",
      "\u7406\u6027\u4E0E\u4FE1\u606F\u662F\u4F60\u719F\u6089\u7684\u5916\u8863\uFF0C\u611F\u53D7\u5C42\u9762\u53E6\u6709\u8282\u62CD\uFF0C\u4E0D\u5FC5\u6025\u7740\u7EDF\u4E00\u3002"
    ],
    water: [
      "\u4F60\u6BD4\u5916\u8868\u66F4\u80FD\u5438\u6536\u6C1B\u56F4\uFF0C\u5185\u5FC3\u6F6E\u6C50\u4E0E\u65E5\u5E38\u8282\u594F\u4E0D\u540C\uFF0C\u8BB0\u5F97\u7559\u72EC\u5904\u3002",
      "\u654F\u611F\u4E0E\u5171\u60C5\u5728\u4F60\u6027\u683C\u91CC\u5360\u6BD4\u5F88\u91CD\uFF0C\u540C\u65F6\u4E5F\u522B\u5F04\u4E22\u4E86\u81EA\u5DF1\u539F\u672C\u7684\u8282\u594F\u3002"
    ]
  };
  var PATTERN_KIND_LABEL = {
    stellium: "\u7FA4\u661F\u6C47\u805A",
    grandTrine: "\u5927\u4E09\u89D2",
    tSquare: "T \u4E09\u89D2",
    grandCross: "\u5927\u5341\u5B57"
  };
  var PATTERN_ELEMENT_LABEL = {
    fire: "\u706B\u8C61",
    earth: "\u571F\u8C61",
    air: "\u98CE\u8C61",
    water: "\u6C34\u8C61"
  };
  var PATTERN_MODE_LABEL = {
    cardinal: "\u57FA\u672C\u5BAB",
    fixed: "\u56FA\u5B9A\u5BAB",
    mutable: "\u53D8\u52A8\u5BAB"
  };
  function describePattern(pattern, planetCn) {
    const names = pattern.members.map(planetCn).join("\u3001");
    switch (pattern.kind) {
      case "stellium": {
        const base = `${names}\u96C6\u4E2D\u5728${pattern.sign ? ZODIAC_CN[pattern.sign] : "\u540C\u4E00\u661F\u5EA7"}\uFF0C\u8BA9\u4F60\u5728\u67D0\u4E2A\u7279\u8D28\u4E0A\u683C\u5916\u9C9C\u660E`;
        return pattern.house ? `${base}\uFF0C\u8FD9\u4EFD\u96C6\u4E2D\u80FD\u91CF\u4E3B\u8981\u843D\u8FDB\u7B2C ${pattern.house} \u5BAB\u7684\u751F\u6D3B\u9886\u57DF\uFF0C\u503C\u5F97\u4F60\u91CD\u70B9\u7ECF\u8425\u3002` : `${base}\uFF0C\u505A\u4E8B\u4E0E\u611F\u53D7\u90FD\u5BB9\u6613\u5E26\u4E0A\u8FD9\u4E2A\u661F\u5EA7\u7684\u9C9C\u660E\u5E95\u8272\u3002`;
      }
      case "grandTrine":
        return `${names}\u5F62\u6210${PATTERN_ELEMENT_LABEL[pattern.element || "fire"]}\u5927\u4E09\u89D2\uFF0C\u76F8\u5173\u5929\u8D4B\u8854\u63A5\u987A\u7545\uFF0C\u987A\u624B\u4E4B\u4F59\u4E5F\u8981\u4E3B\u52A8\u7ED9\u5B83\u627E\u7528\u6B66\u4E4B\u5730\u3002`;
      case "tSquare":
        return `${names}\u6784\u6210${PATTERN_MODE_LABEL[pattern.mode || "cardinal"]}T \u4E09\u89D2\uFF0C\u5F20\u529B\u96C6\u4E2D\u5728\u9876\u70B9\u661F\u4F53\uFF0C\u628A\u5185\u8017\u8F6C\u5316\u6210\u5177\u4F53\u7EC3\u4E60\u5C31\u662F\u7A81\u7834\u53E3\u3002`;
      case "grandCross":
        return `${names}\u7EC4\u6210${PATTERN_MODE_LABEL[pattern.mode || "cardinal"]}\u5927\u5341\u5B57\uFF0C\u591A\u80A1\u529B\u91CF\u4E92\u76F8\u62C9\u626F\uFF0C\u4E00\u6B21\u53EA\u63A8\u52A8\u4E00\u4EF6\u4E8B\u66F4\u5BB9\u6613\u7834\u5C40\u3002`;
    }
  }

  // packages/destiny-engine/src/astrology/dictionaries/module-rules.ts
  var DIGNITY_LABEL = {
    domicile: "\u5165\u5E99",
    exaltation: "\u64E2\u5347",
    detriment: "\u5931\u52BF",
    fall: "\u843D\u9677"
  };
  var DIGNITY_PLAIN_NOTE = {
    domicile: {
      sun: "\u6838\u5FC3\u8868\u8FBE\u56DE\u5230\u719F\u6089\u7684\u571F\u58E4\uFF0C\u81EA\u4FE1\u4E0E\u521B\u9020\u529B\u65BD\u5C55\u5F97\u81EA\u7136\u5927\u65B9\u3002",
      moon: "\u60C5\u7EEA\u56DE\u5230\u719F\u6089\u7684\u5B89\u5168\u57FA\u5730\uFF0C\u7167\u987E\u81EA\u5DF1\u4E0E\u7167\u987E\u522B\u4EBA\u7684\u672C\u80FD\u90FD\u5F88\u987A\u7545\u3002",
      mercury: "\u601D\u7EF4\u4E0E\u8868\u8FBE\u843D\u5728\u987A\u624B\u7684\u9891\u9053\uFF0C\u5B66\u4E60\u3001\u5F52\u7EB3\u4E0E\u628A\u8BDD\u8BF4\u6E05\u695A\u90FD\u5F88\u7701\u529B\u3002",
      venus: "\u7231\u4E0E\u5BA1\u7F8E\u843D\u5728\u8212\u670D\u7684\u571F\u58E4\uFF0C\u7ECF\u8425\u5173\u7CFB\u4E0E\u611F\u53D7\u7F8E\u597D\u90FD\u5F88\u5728\u884C\u3002",
      mars: "\u884C\u52A8\u63A8\u8FDB\u7528\u7684\u662F\u672C\u547D\u719F\u6089\u7684\u65B9\u5F0F\uFF0C\u76EE\u6807\u611F\u548C\u610F\u5FD7\u529B\u53D1\u6325\u5F97\u76F4\u63A5\u987A\u7545\u3002",
      jupiter: "\u4FE1\u5FF5\u4E0E\u5584\u610F\u6709\u8212\u5C55\u7684\u7A7A\u95F4\uFF0C\u5B8F\u89C2\u89C6\u91CE\u548C\u8D44\u6E90\u4FE1\u5FC3\u5BB9\u6613\u81EA\u7136\u751F\u957F\u3002",
      saturn: "\u89C4\u5219\u4E0E\u8D23\u4EFB\u843D\u5728\u64C5\u957F\u7684\u7ED3\u6784\u91CC\uFF0C\u81EA\u5F8B\u548C\u8FB9\u754C\u611F\u80FD\u7A33\u624E\u7A33\u6253\u5730\u53D1\u6325\u3002"
    },
    exaltation: {
      sun: "\u81EA\u5C0A\u4E0E\u5F00\u521B\u529B\u50CF\u88AB\u6DFB\u4E86\u4E00\u628A\u67F4\uFF0C\u6562\u62C5\u5F53\u4E5F\u66F4\u5BB9\u6613\u88AB\u770B\u89C1\u3002",
      moon: "\u60C5\u7EEA\u5728\u7A33\u5B9A\u7684\u8282\u594F\u91CC\u5BB9\u6613\u88AB\u5B89\u629A\uFF0C\u9047\u4E8B\u7684\u97E7\u6027\u4E0E\u7B03\u5B9A\u611F\u66F4\u8DB3\u3002",
      mercury: "\u5206\u6790\u3001\u62C6\u89E3\u4E0E\u4F18\u5316\u7EC6\u8282\u7684\u80FD\u529B\u683C\u5916\u654F\u9510\uFF0C\u80FD\u628A\u590D\u6742\u4E8B\u8BB2\u660E\u767D\u3002",
      venus: "\u6D6A\u6F2B\u4E0E\u5171\u60C5\u529B\u4E30\u76C8\uFF0C\u5BA1\u7F8E\u4E0E\u4F53\u6064\u4ED6\u4EBA\u7684\u80FD\u529B\u5BB9\u6613\u6253\u52A8\u4EBA\u3002",
      mars: "\u884C\u52A8\u88AB\u81EA\u5F8B\u9A7E\u9A6D\uFF0C\u80FD\u4E3A\u4E86\u957F\u671F\u76EE\u6807\u6301\u4E45\u53D1\u529B\u800C\u4E0D\u8F7B\u6613\u6CC4\u6C14\u3002",
      jupiter: "\u5584\u610F\u4E0E\u4FDD\u62A4\u6B32\u76F8\u4E92\u6ECB\u517B\uFF0C\u5BB9\u6613\u5728\u5F52\u5C5E\u611F\u4E0E\u652F\u6301\u4ED6\u4EBA\u65F6\u9047\u5230\u52A9\u529B\u3002",
      saturn: "\u5206\u5BF8\u611F\u4E0E\u8D23\u4EFB\u611F\u5E73\u8861\u5F97\u597D\uFF0C\u5584\u4E8E\u5EFA\u7ACB\u516C\u5E73\u4E14\u53EF\u6301\u7EED\u7684\u5408\u4F5C\u89C4\u5219\u3002"
    },
    detriment: {
      sun: "\u81EA\u6211\u8868\u8FBE\u5BB9\u6613\u5148\u8FC1\u5C31\u7FA4\u4F53\u7406\u5FF5\u6216\u4ED6\u4EBA\u671F\u5F85\uFF0C\u8BB0\u5F97\u4E5F\u7ED9\u4E2A\u4EBA\u6E34\u671B\u7559\u4F4D\u7F6E\u3002",
      moon: "\u96BE\u8FC7\u65F6\u4E60\u60EF\u7528\u505A\u4E8B\u6216\u8BB2\u9053\u7406\u538B\u4F4F\u611F\u53D7\uFF0C\u7EC3\u4E60\u5141\u8BB8\u81EA\u5DF1\u5148\u8106\u5F31\u4E00\u4F1A\u513F\u3002",
      mercury: "\u89C6\u89D2\u8DF3\u8DC3\u6216\u654F\u611F\u591A\u8651\u65F6\u5BB9\u6613\u6F0F\u6389\u7EC6\u8282\uFF0C\u91CD\u8981\u7ED3\u8BBA\u843D\u7EB8\u9762\u6838\u5BF9\u4E00\u904D\u66F4\u7A33\u3002",
      venus: "\u5173\u7CFB\u91CC\u5BB9\u6613\u51B2\u5F97\u592A\u5FEB\u6216\u5BA1\u5F97\u592A\u7EC6\uFF0C\u7ED9\u67D4\u8F6F\u548C\u4E0D\u786E\u5B9A\u7559\u4E00\u70B9\u7A7A\u95F4\u3002",
      mars: "\u884C\u52A8\u524D\u5BB9\u6613\u5148\u987E\u8651\u5E73\u8861\u6216\u8212\u9002\uFF0C\u628A\u4F18\u5148\u7EA7\u8BF4\u6E05\u695A\u540E\u53CD\u800C\u66F4\u7701\u529B\u3002",
      jupiter: "\u6CE8\u610F\u529B\u5BB9\u6613\u9677\u5728\u7EC6\u788E\u4FE1\u606F\u91CC\uFF0C\u5B9A\u671F\u628A\u89C6\u7EBF\u62AC\u56DE\u5927\u65B9\u5411\u66F4\u4E0D\u5BB9\u6613\u8FF7\u8DEF\u3002",
      saturn: "\u89C4\u5219\u8981\u6C42\u5BB9\u6613\u548C\u60C5\u611F\u6216\u9762\u5B50\u6253\u67B6\uFF0C\u628A\u8BED\u6C14\u653E\u8F6F\u4E00\u70B9\u53CD\u800C\u66F4\u597D\u6267\u884C\u3002"
    },
    fall: {
      sun: "\u5BB9\u6613\u628A\u522B\u4EBA\u7684\u8BC4\u4EF7\u653E\u5728\u81EA\u6211\u524D\u9762\uFF0C\u505A\u9009\u62E9\u524D\u5148\u95EE\u4E00\u53E5\u300C\u6211\u81EA\u5DF1\u60F3\u8981\u4EC0\u4E48\u300D\u3002",
      moon: "\u60C5\u7EEA\u6CE2\u52A8\u4E60\u60EF\u5F80\u6DF1\u5904\u85CF\uFF0C\u627E\u4E00\u4E2A\u53EF\u4FE1\u4EFB\u7684\u4EBA\u628A\u611F\u53D7\u8BF4\u51FA\u53E3\u4F1A\u8F7B\u677E\u5F88\u591A\u3002",
      mercury: "\u76F4\u89C9\u548C\u60F3\u8C61\u529B\u8DD1\u5728\u903B\u8F91\u524D\u9762\uFF0C\u5173\u952E\u7EA6\u5B9A\u548C\u65F6\u95F4\u70B9\u5199\u4E0B\u6765\u66F4\u4E0D\u5BB9\u6613\u504F\u5DEE\u3002",
      venus: "\u5BF9\u7231\u5BB9\u6613\u6311\u5254\u6216\u7406\u60F3\u5316\uFF0C\u770B\u89C1\u771F\u5B9E\u7684\u4EBA\u6BD4\u8FFD\u6C42\u5B8C\u7F8E\u7684\u5267\u672C\u66F4\u6ECB\u517B\u5173\u7CFB\u3002",
      mars: "\u884C\u52A8\u529B\u53D7\u5B89\u5168\u611F\u6216\u60C5\u7EEA\u7275\u5236\uFF0C\u5148\u5B89\u987F\u597D\u5185\u5FC3\u8282\u594F\u518D\u63A8\u8FDB\u4E8B\u60C5\u66F4\u7A33\u3002",
      jupiter: "\u6269\u5F20\u613F\u671B\u5BB9\u6613\u88AB\u73B0\u5B9E\u987E\u8651\u6216\u7EC6\u788E\u4E8B\u52A1\u7ECA\u4F4F\uFF0C\u628A\u5927\u76EE\u6807\u5207\u6210\u5C0F\u6B65\u6162\u8DD1\u66F4\u597D\u8D70\u3002",
      saturn: "\u81EA\u5F8B\u8981\u6C42\u548C\u5F53\u4E0B\u51B2\u52A8\u4E92\u76F8\u62C9\u626F\uFF0C\u628A\u957F\u8FDC\u7EAA\u5F8B\u62C6\u6210\u77ED\u5468\u671F\u4EFB\u52A1\u66F4\u5BB9\u6613\u575A\u6301\u3002"
    }
  };
  function dignityPlainNote(dignity, body, sign) {
    return `${ZODIAC_CN[sign]}\uFF08${DIGNITY_LABEL[dignity]}\uFF09\uFF1A${DIGNITY_PLAIN_NOTE[dignity][body]}`;
  }
  var ELEMENT_BRIEF = {
    fire: "\u706B\u8C61\u7684\u884C\u52A8\u76F4\u89C9",
    earth: "\u571F\u8C61\u7684\u8E0F\u5B9E\u5EFA\u6784",
    air: "\u98CE\u8C61\u7684\u601D\u8003\u8FDE\u63A5",
    water: "\u6C34\u8C61\u7684\u611F\u53D7\u5171\u60C5"
  };

  // packages/destiny-engine/src/astrology/local-report.ts
  function netCharCount(text) {
    let count = 0;
    for (const ch of text) {
      if (/[\p{Script=Han}A-Za-z0-9]/u.test(ch)) count += 1;
    }
    return count;
  }
  function localWeekWindow(timezone, at) {
    const wall = wallClockAt(timezone, at);
    const dayIndex = Math.floor(Date.UTC(wall.year, wall.month - 1, wall.day) / 864e5);
    const weekday = ((dayIndex + 4) % 7 + 7) % 7;
    const daysSinceMonday = (weekday + 6) % 7;
    const addDays = (base, days) => {
      const d = new Date(Date.UTC(base.year, base.month - 1, base.day + days));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    };
    const monday = addDays(wall, -daysSinceMonday);
    const nextMonday = addDays(monday, 7);
    const s = resolveLocalWallTime({ ...monday, hour: 0, minute: 0 }, timezone, { disambiguation: "first" });
    const e = resolveLocalWallTime({ ...nextMonday, hour: 0, minute: 0 }, timezone, { disambiguation: "first" });
    return { startMs: s.utcMs, endMs: e.utcMs };
  }
  var TOPIC_TO_MODULE = {
    self: "who",
    love: "love",
    career: "career",
    recent: "week"
  };
  function stripEndPunctuation(text) {
    return text.replace(/[。．.！!？?；;，,：:]+$/u, "");
  }
  function capSentence(firstChoice, fallbackChoices, maxNetChars) {
    var _a;
    for (const c of [firstChoice, ...fallbackChoices]) {
      if (c && netCharCount(c) <= maxNetChars) return c;
    }
    return (_a = fallbackChoices[fallbackChoices.length - 1]) != null ? _a : firstChoice;
  }
  function signLabel(sign, degree, allowDegree) {
    if (!sign) return "\u533A\u95F4\u8DE8\u5EA7\u5F85\u5B9A";
    const deg = allowDegree && degree !== null ? `${Math.floor(degree)}\xB0` : "";
    return `${ZODIAC_CN[sign]}${deg}`;
  }
  function pickAspectRefsForModule(facts, focusBodies, limit = 1) {
    const focus = new Set(focusBodies);
    return facts.aspects.filter(
      (a) => a.stability === "stable" && a.source !== null && a.target !== null && (focus.has(a.source) || focus.has(a.target))
    ).sort((a, b) => {
      var _a, _b;
      return ((_a = b.strength) != null ? _a : 0) - ((_b = a.strength) != null ? _b : 0);
    }).slice(0, limit).map(aspectRefKey);
  }
  function buildLocalAstrologyReport(facts, analysis, options = {}) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n, _o, _p, _q, _r, _s, _t, _u, _v;
    const at = (_a = options.at) != null ? _a : /* @__PURE__ */ new Date();
    const topic = options.topic || null;
    const hasHouses = facts.houses.length > 0;
    const allowDegree = facts.dataCompleteness === "with-houses";
    const timeZone = facts.timezone || "Asia/Shanghai";
    const planetOf = (body) => facts.planets.find((p) => p.body === body);
    const sun = planetOf("sun");
    const moon = planetOf("moon");
    const sunEl = sun.sign ? SIGN_ELEMENT[sun.sign] : null;
    const moonEl = moon.sign ? SIGN_ELEMENT[moon.sign] : null;
    const headlineCandidates = [];
    const pushCand = (text, refs) => {
      if (netCharCount(text) >= 18 && netCharCount(text) <= 28) {
        headlineCandidates.push({ text, factReferences: refs });
      }
    };
    const stableAspects = facts.aspects.filter((a) => a.stability === "stable");
    const aspectThemes = [
      { bodies: ["sun", "moon"], text: "\u5916\u5728\u7684\u9009\u62E9\u548C\u5185\u5FC3\u7684\u9700\u6C42\u5E38\u62C9\u626F\uFF0C\u800C\u8FD9\u6B63\u662F\u4F60\u6210\u957F\u7684\u71C3\u6599\u3002" },
      { bodies: ["sun", "jupiter"], text: "\u4F60\u5929\u751F\u5BB9\u6613\u770B\u89C1\u53EF\u80FD\u6027\uFF0C\u7EC3\u4E60\u628A\u4E50\u89C2\u843D\u6210\u5177\u4F53\u7684\u4E0B\u4E00\u6B65\u3002" },
      { bodies: ["sun", "saturn"], text: "\u4F60\u5BF9\u81EA\u5DF1\u7684\u8981\u6C42\u4E00\u76F4\u5F88\u9AD8\uFF0C\u7EC3\u4E60\u628A\u6807\u51C6\u53D8\u6210\u8282\u594F\uFF0C\u800C\u4E0D\u662F\u538B\u529B\u3002" },
      { bodies: ["moon", "venus"], text: "\u4F60\u5BF9\u7231\u4E0E\u7F8E\u5929\u751F\u654F\u611F\uFF0C\u7EC3\u4E60\u628A\u8FD9\u4EFD\u654F\u611F\u53D8\u6210\u7167\u987E\u81EA\u5DF1\u7684\u80FD\u529B\u3002" },
      { bodies: ["moon", "saturn"], text: "\u60C5\u7EEA\u4E60\u60EF\u5148\u6536\u8D77\u6765\uFF0C\u7EC3\u4E60\u5728\u4FE1\u4EFB\u7684\u4EBA\u9762\u524D\u5148\u5F00\u53E3\u3002" },
      { bodies: ["mercury", "venus"], text: "\u4F60\u6709\u628A\u8BDD\u8BF4\u5F97\u597D\u542C\u7684\u5929\u8D4B\uFF0C\u7EC3\u4E60\u7528\u5B83\u8BF4\u51FA\u771F\u6B63\u91CD\u8981\u7684\u4E8B\u3002" },
      { bodies: ["mars", "venus"], text: "\u7231\u548C\u884C\u52A8\u529B\u5728\u4F60\u8EAB\u4E0A\u4F4F\u5F97\u5F88\u8FD1\uFF0C\u7EC3\u4E60\u8BA9\u559C\u6B22\u53D8\u6210\u5177\u4F53\u7684\u9760\u8FD1\u3002" }
    ];
    for (const th of aspectThemes) {
      if (stableAspects.some((a) => a.source === th.bodies[0] && a.target === th.bodies[1] || a.source === th.bodies[1] && a.target === th.bodies[0])) {
        pushCand(th.text, [`planet:${th.bodies[0]}:sign`, `planet:${th.bodies[1]}:sign`]);
      }
    }
    if (analysis.dominantMismatch && analysis.dominantElement) {
      for (const text of DOMINANT_MISMATCH_HEADLINES[analysis.dominantElement]) {
        pushCand(text, ["planet:sun:sign", moon.sign ? "planet:moon:sign" : "planet:venus:sign"]);
      }
    }
    if (sunEl && moonEl) {
      pushCand(SUN_MOON_HEADLINES[`${sunEl}-${moonEl}`], ["planet:sun:sign", "planet:moon:sign"]);
    }
    if (sunEl) {
      pushCand(SUN_ELEMENT_HEADLINES[sunEl], ["planet:sun:sign", facts.angles.ascendant.sign ? "angle:ascendant:sign" : moon.sign ? "planet:moon:sign" : "planet:venus:sign"]);
    }
    const seed = seedFromFacts(facts);
    const chosenHeadline = headlineCandidates.length > 0 ? headlineCandidates[seed % headlineCandidates.length] : null;
    const headlineText = chosenHeadline && netCharCount(chosenHeadline.text) >= 18 && netCharCount(chosenHeadline.text) <= 28 ? chosenHeadline.text : "\u4F60\u7684\u8282\u594F\u6709\u81EA\u5DF1\u7684\u5C42\u6B21\uFF0C\u7EC3\u4E60\u628A\u6CE8\u610F\u529B\u653E\u56DE\u5F53\u4E0B\u80FD\u505A\u7684\u4E00\u5C0F\u6B65\u3002";
    const headlineRefs = sanitizeHeadlineRefs((_b = chosenHeadline == null ? void 0 : chosenHeadline.factReferences) != null ? _b : [], facts, analysis);
    const bigThree = {
      sun: sun.sign ? SUN_READINGS[sun.sign] : null,
      moon: moon.sign ? MOON_READINGS[moon.sign] : null,
      ascendant: facts.angles.ascendant.sign ? ASCENDANT_READINGS[facts.angles.ascendant.sign] : null
    };
    const h7 = (_c = analysis.houseRulers.find((r) => r.house === 7)) != null ? _c : null;
    const h10 = (_d = analysis.houseRulers.find((r) => r.house === 10)) != null ? _d : null;
    const inHouse = (h) => facts.planets.some((p) => p.house === h);
    const hasEmptyH7 = hasHouses && h7 !== null && !inHouse(7) && h7.placementHouse !== null;
    const hasEmptyH10 = hasHouses && h10 !== null && !inHouse(10) && h10.placementHouse !== null;
    const modulesRaw = [];
    {
      const rulerCopy = analysis.chartRuler ? buildSelfRulerCopy(analysis.chartRuler.ruler, analysis.chartRuler.placementHouse, analysis.chartRuler.sign ? ZODIAC_CN[analysis.chartRuler.sign] : null) : null;
      const sunPlain = sun.sign ? SUN_READINGS[sun.sign].plain : "";
      const sunFallback = sun.sign ? `\u4F60\u7684\u6838\u5FC3\u6C14\u8D28\u5E26\u300C${SIGN_STYLE[sun.sign]}\u300D\u7684\u5E95\u8272\uFF0C\u5148\u770B\u6E05\u81EA\u5DF1\u7684\u65B9\u5411\u518D\u51FA\u624B\u3002` : "\u592A\u9633\u6838\u5FC3\u843D\u70B9\u8DE8\u5EA7\uFF0C\u8FD9\u4E00\u843D\u70B9\u5148\u4FDD\u7559\u89C2\u5BDF\uFF0C\u522B\u6025\u7740\u7528\u4E00\u4E2A\u6807\u7B7E\u6846\u4F4F\u81EA\u5DF1\u3002";
      const rulerFull = rulerCopy ? `${stripEndPunctuation(rulerCopy.text)}\u3002` : "";
      const rulerBrief = ((_e = analysis.chartRuler) == null ? void 0 : _e.placementHouse) ? `\u547D\u4E3B\u661F${PLANET_CN[analysis.chartRuler.ruler]}\u843D\u7B2C ${analysis.chartRuler.placementHouse} \u5BAB\uFF0C\u4F60\u7684\u91CD\u5FC3\u5728${SHORT_SELF_FIELD[analysis.chartRuler.placementHouse]}\u3002` : ((_f = analysis.chartRuler) == null ? void 0 : _f.sign) ? `\u547D\u4E3B\u661F${PLANET_CN[analysis.chartRuler.ruler]}\u843D${ZODIAC_CN[analysis.chartRuler.sign]}\uFF0C\u884C\u4E8B\u65B9\u5F0F\u504F${SIGN_STYLE[analysis.chartRuler.sign]}\u3002` : "";
      const moonBrief = moon.sign ? `\u6708\u4EAE\u5728${ZODIAC_CN[moon.sign]}\uFF0C\u8BA9\u4F60\u770B\u91CD\u300C${MOON_TAG[moon.sign]}\u300D\u3002` : "";
      const candidates = [
        `${sunPlain || sunFallback}${rulerFull}`,
        `${sunPlain || sunFallback}${rulerBrief}`,
        `${sunFallback}${rulerBrief}${moonBrief}`,
        `${sunPlain || sunFallback}${moonBrief}`
      ];
      const summary = capSentence(candidates[0], candidates.slice(1), 120);
      const refs = filterAllowedFactReferences(
        [
          "planet:sun:sign",
          ...analysis.chartRuler ? ["ruler:ascendant"] : [],
          ...moon.sign ? ["planet:moon:sign"] : [],
          ...facts.angles.ascendant.sign ? ["angle:ascendant:sign"] : [],
          ...pickAspectRefsForModule(facts, ["sun"], 1)
        ],
        facts,
        { analysis }
      ).slice(0, 4);
      const scenario = sun.sign ? `\u9047\u5230\u9700\u8981\u8868\u6001\u7684\u573A\u5408\uFF0C\u4F60\u5F80\u5F80\u5148\u9732\u51FA\u300C${SIGN_STYLE[sun.sign]}\u300D\u7684\u90A3\u4E00\u9762\uFF0C\u719F\u6089\u4E4B\u540E\u624D\u8BA9\u4EBA\u770B\u89C1\u91CC\u9762\u66F4\u7EC6\u7684\u5FC3\u601D\u3002` : void 0;
      modulesRaw.push({
        id: "who",
        title: ASTROLOGY_MODULE_TITLE.who,
        summary,
        tags: ["\u81EA\u6211\u4E3B\u8F74", sunEl ? ELEMENT_BRIEF[sunEl] : "\u5185\u5728\u5E95\u8272"],
        action: sun.sign ? SUN_READINGS[sun.sign].action : "\u7ED9\u81EA\u5DF1\u5341\u5206\u949F\u5B89\u9759\u4E66\u5199\uFF0C\u8BB0\u4E0B\u672C\u5468\u6700\u60F3\u505A\u7684\u4E09\u4EF6\u4E8B\u3002",
        factReferences: refs,
        scenario
      });
    }
    {
      const venus = planetOf("venus");
      const lead = venus.sign ? `\u91D1\u661F\u843D${signLabel(venus.sign, venus.degree, allowDegree)}\uFF0C\u4F60\u5728\u4EB2\u5BC6\u5173\u7CFB\u91CC\u770B\u91CD\u300C${SIGN_STYLE[venus.sign]}\u300D\u7684\u4E92\u52A8\u8D28\u611F\u3002` : "\u91D1\u661F\u5728\u533A\u95F4\u91CC\u8DE8\u5EA7\uFF0C\u8FD9\u4E00\u843D\u70B9\u5148\u4FDD\u7559\u89C2\u5BDF\uFF0C\u5173\u7CFB\u91CC\u7684\u5BA1\u7F8E\u504F\u597D\u6682\u4E0D\u6025\u7740\u4E0B\u5B9A\u8BBA\u3002";
      const loveFallbacks = [];
      if (h7) {
        const copy = buildSeventhRulerCopy(h7.ruler, h7.placementHouse);
        const empty7Short = hasEmptyH7 ? "7 \u5BAB\u4E3A\u7A7A\u5BAB\uFF0C\u53C2\u8003\u5BAB\u4E3B\u661F\u843D\u70B9\u66F4\u6E05\u695A\u3002" : "";
        const noticeLong = hasEmptyH7 ? emptyHouseNotice(7, "love") : "";
        const copySentences = copy.text.split("\u3002").map((s) => s.trim()).filter(Boolean);
        const firstSentence = copySentences[0] ? `${copySentences[0]}\u3002` : "";
        const fullTail = stripEndPunctuation(copySentences.slice(1).join(""));
        loveFallbacks.push(
          `${noticeLong}${copy.text}`,
          `${empty7Short}${firstSentence}${fullTail ? fullTail + "\u3002" : ""}`,
          `${empty7Short}${firstSentence}`
        );
      }
      if (moon.sign) loveFallbacks.push(`\u6708\u4EAE\u843D\u5728${ZODIAC_CN[moon.sign]}\uFF0C\u8BA9\u4F60\u5B89\u5FC3\u4E0B\u6765\u7684\u65B9\u5F0F\u662F\u300C${MOON_TAG[moon.sign]}\u300D\u3002`);
      loveFallbacks.push("\u628A\u4F60\u5728\u610F\u7684\u76F8\u5904\u7EC6\u8282\u8BF4\u51FA\u53E3\uFF0C\u6BD4\u7B49\u5BF9\u65B9\u731C\u66F4\u6709\u6548\u3002");
      const summary = capSentence(loveFallbacks[0] ? `${lead}${loveFallbacks[0]}` : lead, loveFallbacks.map((f) => `${lead}${f}`), 120);
      const refs = filterAllowedFactReferences(
        [
          ...venus.sign ? ["planet:venus:sign"] : [],
          ...h7 ? ["ruler:7"] : [],
          ...(h7 == null ? void 0 : h7.placementHouse) ? [`house:${h7.placementHouse}`] : [],
          ...moon.sign ? ["planet:moon:sign"] : [],
          ...pickAspectRefsForModule(facts, ["venus", "moon"], 1)
        ],
        facts,
        { analysis }
      ).slice(0, 5);
      modulesRaw.push({
        id: "love",
        title: ASTROLOGY_MODULE_TITLE.love,
        summary,
        tags: ["\u4EB2\u5BC6\u5173\u7CFB", (h7 == null ? void 0 : h7.cuspSign) ? `${ZODIAC_CN[h7.cuspSign]}\u4E03\u5BAB` : "\u76F8\u5904\u8282\u594F"],
        action: venus.sign ? "\u7EC3\u4E60\u5728\u5173\u7CFB\u91CC\u76F4\u63A5\u8868\u8FBE\u4E00\u6B21\u5177\u4F53\u504F\u597D\uFF0C\u800C\u4E0D\u662F\u8BA9\u5BF9\u65B9\u731C\u3002" : "\u672C\u5468\u591A\u7559\u610F\u81EA\u5DF1\u5728\u76F8\u5904\u91CC\u771F\u6B63\u653E\u677E\u7684\u65F6\u523B\u3002",
        factReferences: refs
      });
    }
    {
      const mars = planetOf("mars");
      const saturn = planetOf("saturn");
      const lead = mars.sign ? `\u706B\u661F\u843D${signLabel(mars.sign, mars.degree, allowDegree)}\uFF0C\u4F60\u63A8\u52A8\u4E8B\u60C5\u7684\u8282\u594F\u504F\u300C${SIGN_STYLE[mars.sign]}\u300D\u3002` : "\u706B\u661F\u5728\u533A\u95F4\u91CC\u8DE8\u5EA7\uFF0C\u8FD9\u4E00\u843D\u70B9\u5148\u4FDD\u7559\u89C2\u5BDF\uFF0C\u884C\u52A8\u8282\u594F\u5B9C\u6309\u5F53\u4E0B\u72B6\u6001\u7075\u6D3B\u8C03\u6574\u3002";
      const careerFallbacks = [];
      if (h10) {
        const copy = buildTenthRulerCopy(h10.ruler, h10.placementHouse);
        const noticeLong = hasEmptyH10 ? emptyHouseNotice(10, "career") : "";
        const noticeShortClean = hasEmptyH10 ? "10 \u5BAB\u4E3A\u7A7A\u5BAB\uFF0C\u53C2\u8003\u5BAB\u4E3B\u661F\u843D\u70B9\u66F4\u6E05\u695A\u3002" : "";
        const copySentences = copy.text.split("\u3002").map((s) => s.trim()).filter(Boolean);
        const firstSentence = copySentences[0] ? `${copySentences[0]}\u3002` : "";
        const tail = copySentences.slice(1).join("");
        careerFallbacks.push(
          `${noticeLong}${copy.text}`,
          `${noticeLong}${firstSentence}${tail ? stripEndPunctuation(tail) + "\u3002" : ""}`,
          `${noticeShortClean}${firstSentence}`,
          `${noticeShortClean}10 \u5BAB\u4E3B${PLANET_CN[h10.ruler]}${h10.placementHouse ? `\u843D\u7B2C ${h10.placementHouse} \u5BAB` : ""}\uFF0C\u53D1\u529B\u70B9\u843D\u5728${(_h = CAREER_FIELD_SHORT[(_g = h10.placementHouse) != null ? _g : 0]) != null ? _h : "\u957F\u671F\u4E13\u4E1A\u79EF\u7D2F"}\u3002`
        );
      }
      if (saturn.sign) careerFallbacks.push((_i = planetHouseText("saturn", saturn.house)) != null ? _i : `\u571F\u661F\u843D${ZODIAC_CN[saturn.sign]}\uFF0C\u804C\u4E1A\u4F18\u52BF\u6765\u81EA\u957F\u671F\u7EAA\u5F8B\u3002`);
      careerFallbacks.push("\u628A\u5927\u76EE\u6807\u62C6\u6210\u5B63\u5EA6\u91CC\u7A0B\u7891\uFF0C\u4F60\u7684\u804C\u4E1A\u8DEF\u5F84\u4F1A\u66F4\u7A33\u3002");
      const summary = capSentence(
        careerFallbacks[0] ? `${lead}${careerFallbacks[0]}` : lead,
        careerFallbacks.map((f) => `${lead}${f}`),
        120
      );
      const mcRef = facts.angles.midheaven.sign ? "angle:midheaven:sign" : null;
      const refs = filterAllowedFactReferences(
        [
          ...mars.sign ? ["planet:mars:sign"] : [],
          ...h10 ? ["ruler:10"] : [],
          ...(h10 == null ? void 0 : h10.placementHouse) ? [`house:${h10.placementHouse}`] : [],
          ...mcRef ? [mcRef] : [],
          ...pickAspectRefsForModule(facts, ["mars", "saturn"], 1)
        ],
        facts,
        { analysis }
      ).slice(0, 5);
      modulesRaw.push({
        id: "career",
        title: ASTROLOGY_MODULE_TITLE.career,
        summary,
        tags: ["\u4E8B\u4E1A\u8282\u594F", h10 ? `${ZODIAC_CN[h10.cuspSign].replace("\u5EA7", "")}\u4E8B\u4E1A\u4F4D` : "\u957F\u671F\u4E3B\u4E49"],
        action: "\u628A\u4E00\u4E2A\u62D6\u5EF6\u7684\u5DE5\u4F5C\u4EFB\u52A1\u5207\u6210 25 \u5206\u949F\u4E00\u6BB5\uFF0C\u5148\u505A\u4E24\u6BB5\u518D\u8BC4\u4F30\u3002",
        factReferences: refs
      });
    }
    {
      const d0 = (_j = analysis.dignities.find((d) => d.dignity === "domicile" || d.dignity === "exaltation")) != null ? _j : null;
      const mainPattern = (_l = (_k = analysis.patterns.find((p) => p.kind === "grandTrine")) != null ? _k : analysis.patterns.find((p) => p.kind === "stellium")) != null ? _l : analysis.patterns[0];
      const domElText = analysis.dominantElement ? ELEMENT_BRIEF[analysis.dominantElement] : "\u6838\u5FC3\u5143\u7D20";
      const summaries = [];
      if (d0) {
        const patternPart = !mainPattern ? "" : mainPattern.kind === "tSquare" || mainPattern.kind === "grandCross" ? `${PATTERN_KIND_LABEL[mainPattern.kind]}\u5E26\u7740\u5F20\u529B\uFF0C\u628A\u62C9\u626F\u62C6\u89E3\u6210\u5177\u4F53\u7EC3\u4E60\u5C31\u662F\u7A81\u7834\u53E3\u3002` : mainPattern.kind === "grandTrine" ? `${PATTERN_KIND_LABEL[mainPattern.kind]}\u5E26\u6765\u987A\u7545\u52BF\u80FD\uFF0C\u9002\u5408\u987A\u52BF\u628A\u5929\u8D4B\u6DF1\u8015\u6210\u4F5C\u54C1\u3002` : `${PATTERN_KIND_LABEL[mainPattern.kind]}\u8BA9\u80FD\u91CF\u66F4\u96C6\u4E2D\uFF0C\u9002\u5408\u805A\u7126\u4E00\u4E2A\u65B9\u5411\u957F\u671F\u6DF1\u8015\u3002`;
        const dignityNote = stripEndPunctuation(dignityPlainNote(d0.dignity, d0.body, d0.sign));
        summaries.push(`${dignityNote}\uFF0C\u8FD9\u9897${PLANET_CN[d0.body]}\u7ED9\u4F60\u7684${THEME_OF[d0.body]}\u6DFB\u4E86\u5E95\u6C14\u3002${patternPart}`);
        summaries.push(`${ZODIAC_CN[d0.sign]}\u7684${PLANET_CN[d0.body]}\u72B6\u6001\u5F88\u624E\u5B9E\uFF08${DIGNITY_LABEL[d0.dignity]}\uFF09\uFF0C\u7ED9\u4F60\u7684${THEME_OF[d0.body]}\u52A0\u4E86\u5206\uFF0C\u6562\u7528\u6BD4\u85CF\u7740\u66F4\u6709\u7528\u3002`);
      }
      if (mainPattern) summaries.push(describePattern(mainPattern, (b) => PLANET_CN[b]));
      summaries.push(`\u4F60\u6700\u7A81\u51FA\u7684\u8D44\u6E90\u662F${domElText}\uFF0C\u5904\u7406\u719F\u6089\u7684\u8BAE\u9898\u66F4\u987A\u624B\uFF0C\u8BB0\u5F97\u7ED9\u5B83\u5B89\u6392\u7A33\u5B9A\u7684\u7EC3\u4E60\u573A\u3002`);
      const summary = capSentence(summaries[0], summaries.slice(1), 120);
      const blindLead = analysis.dominantMismatch ? "\u76F2\u70B9\u5728\u4E8E\u5916\u5728\u671F\u5F85\u4E0E\u4F60\u771F\u5B9E\u8282\u594F\u4E0D\u4E00\u81F4\u65F6\u5BB9\u6613\u5185\u8017" : analysis.dignities.some((d) => d.dignity === "detriment" || d.dignity === "fall") ? "\u76F2\u70B9\u5728\u4E8E\u90E8\u5206\u661F\u4F53\u7528\u529B\u65B9\u5F0F\u7ED5\u5F2F\uFF0C\u5BB9\u6613\u5728\u4E0D\u64C5\u957F\u7684\u73AF\u8282\u786C\u6491" : "\u76F2\u70B9\u5728\u4E8E\u592A\u4F9D\u8D56\u719F\u6089\u8DEF\u5F84\uFF0C\u9047\u5230\u65B0\u89C4\u5219\u65F6\u8F6C\u5411\u504F\u6162";
      const action = `${blindLead}\uFF0C\u672C\u5468\u523B\u610F\u7EC3\u4E00\u6B21\u300C\u53EA\u505A\u5230\u516B\u5206\u5C31\u4EA4\u7A3F\u300D\u3002`;
      const refs = filterAllowedFactReferences(
        [
          ...d0 ? [`planet:${d0.body}:sign`] : [],
          ...mainPattern ? [mainPattern.id] : [],
          ...sun.sign ? ["planet:sun:sign"] : [],
          ...((_n = (_m = facts.extraPoints) == null ? void 0 : _m.chiron) == null ? void 0 : _n.sign) ? ["point:chiron:sign"] : []
        ],
        facts,
        { analysis }
      ).slice(0, 4);
      modulesRaw.push({
        id: "strengths",
        title: ASTROLOGY_MODULE_TITLE.strengths,
        summary,
        tags: [
          d0 ? `${PLANET_CN[d0.body]}${DIGNITY_LABEL[d0.dignity]}` : analysis.dominantElement ? `${PATTERN_ELEMENT_LABEL[analysis.dominantElement]}\u5E95\u8272` : "\u5929\u8D4B\u5E95\u8272",
          mainPattern ? PATTERN_KIND_LABEL[mainPattern.kind] : "\u4F18\u52BF\u7EC3\u4E60"
        ],
        action,
        factReferences: refs
      });
    }
    const selected = selectDisplayTransits(facts);
    const selectedKeys = selected.map((s) => transitRefKey(s.fact));
    const weekWindow = localWeekWindow(timeZone, at);
    const weekRange = formatWeekRange(weekWindow.startMs, weekWindow.endMs, timeZone);
    const keyAspects = stableAspects.slice().sort((a, b) => {
      var _a2, _b2;
      return ((_a2 = b.strength) != null ? _a2 : 0) - ((_b2 = a.strength) != null ? _b2 : 0);
    }).slice(0, 5).map((a) => {
      const triple = aspectTriple(a.source, a.target, a.type);
      return { refKey: aspectRefKey(a), energy: triple.energy, life: triple.life, practice: triple.practice };
    });
    const transitsSection = {
      weekRange,
      transitNote: (_p = (_o = guidanceText(selected.map((s) => s.fact), timeZone)) == null ? void 0 : _o.transitNote) != null ? _p : "",
      opportunity: (_r = (_q = guidanceText(selected.map((s) => s.fact), timeZone)) == null ? void 0 : _q.opportunity) != null ? _r : "",
      caution: (_t = (_s = guidanceText(selected.map((s) => s.fact), timeZone)) == null ? void 0 : _s.caution) != null ? _t : "",
      action: (_v = (_u = guidanceText(selected.map((s) => s.fact), timeZone)) == null ? void 0 : _u.action) != null ? _v : "",
      transitReferences: filterAllowedFactReferences(selectedKeys, facts, { transitRefKeys: selectedKeys }),
      keyAspects: filterKeyAspects(keyAspects, facts)
    };
    const guidance = buildTransitGuidance(selected.map((s) => s.fact), timeZone);
    let weekSummary;
    if (guidance && selected[0]) {
      const tight = selected[0].fact;
      const tail = tight.exact ? "\u672C\u5468\u6B63\u503C\u7CBE\u786E\u6210\u76F8\uFF0C\u611F\u53D7\u529B\u6700\u5F3A\u3002" : `${phaseShort(tight.phase)}\u3002`;
      weekSummary = `${weekRange}\uFF1A\u884C\u8FD0${PLANET_CN[tight.transitingBody]}\u4E0E\u672C\u547D${PLANET_CN[tight.natalTarget]}\u6210\u76F8\uFF0C\u6700\u5C0F\u504F\u5DEE ${tight.minOrb.toFixed(2)} \u5EA6\uFF0C${tail}`;
    } else {
      weekSummary = `${weekRange}\uFF1A\u672C\u5468\u884C\u8FD0\u6CA1\u6709\u5BC6\u96C6\u89E6\u53D1\u4F60\u7684\u6838\u5FC3\u843D\u70B9\uFF0C\u9002\u5408\u628A\u8282\u594F\u653E\u6162\u534A\u62CD\uFF0C\u56DE\u5934\u6253\u7406\u672C\u547D\u76D8\u91CC\u6700\u957F\u671F\u7684\u4E3B\u9898\u3002`;
    }
    const weekRefs = transitsSection.transitReferences.length > 0 ? transitsSection.transitReferences : filterAllowedFactReferences(["planet:sun:sign", ...moon.sign ? ["planet:moon:sign"] : []], facts, { analysis });
    modulesRaw.push({
      id: "week",
      title: ASTROLOGY_MODULE_TITLE.week,
      summary: weekSummary,
      tags: ["\u672C\u5468", guidance && selected[0] ? `\u6700\u7D27\u504F\u5DEE ${selected[0].fact.minOrb.toFixed(2)} \u5EA6` : "\u672C\u547D\u957F\u671F\u7ED3\u6784"],
      action: (guidance == null ? void 0 : guidance.action) || "\u672C\u5468\u9009\u4E00\u4E2A\u56FA\u5B9A\u7684\u5C0F\u4EEA\u5F0F\u575A\u6301\u4E03\u5929\uFF0C\u6BD4\u8FFD\u65B0\u8BA1\u5212\u66F4\u6709\u5E2E\u52A9\u3002",
      factReferences: weekRefs,
      weekly: guidance ? {
        weekRange,
        transitNote: guidance.transitNote,
        opportunity: guidance.opportunity,
        caution: guidance.caution,
        action: guidance.action,
        factReferences: transitsSection.transitReferences
      } : null
    });
    const dedupedModules = dedupeModuleSummaries(modulesRaw, facts, allowDegree);
    const finalModules = dedupedModules.map((m) => {
      var _a2;
      return {
        ...m,
        action: m.id === "week" ? ((_a2 = m.weekly) == null ? void 0 : _a2.action) || m.action : m.action,
        factReferences: filterAllowedFactReferences(m.factReferences, facts, { analysis, transitRefKeys: selectedKeys }).filter(
          (ref) => !(m.id === "week" && m.weekly) || ref.startsWith("transit:")
        )
      };
    });
    return {
      headline: { text: headlineText, factReferences: headlineRefs },
      bigThree,
      modules: orderModulesByTopic(finalModules, topic ? TOPIC_TO_MODULE[topic] : null),
      transits: {
        ...transitsSection,
        transitReferences: filterAllowedFactReferences(transitsSection.transitReferences, facts, { transitRefKeys: selectedKeys })
      }
    };
  }
  var SHORT_SELF_FIELD = {
    1: "\u81EA\u6211\u8868\u8FBE\u4E0E\u8282\u594F",
    2: "\u4EF7\u503C\u611F\u4E0E\u6536\u5165",
    3: "\u5B66\u4E60\u4E0E\u65E5\u5E38\u8868\u8FBE",
    4: "\u5BB6\u5EAD\u4E0E\u5B89\u5168\u611F",
    5: "\u70ED\u7231\u4E0E\u521B\u9020",
    6: "\u65E5\u5E38\u79E9\u5E8F\u4E0E\u5065\u5EB7",
    7: "\u4E00\u5BF9\u4E00\u5173\u7CFB",
    8: "\u6DF1\u5EA6\u4FE1\u4EFB\u4E0E\u6295\u5165",
    9: "\u8FDC\u65B9\u89C6\u91CE\u4E0E\u4FE1\u5FF5",
    10: "\u4E8B\u4E1A\u4E0E\u793E\u4F1A\u89D2\u8272",
    11: "\u793E\u7FA4\u4E0E\u672A\u6765\u613F\u666F",
    12: "\u5185\u5728\u7559\u767D\u4E0E\u72EC\u5904"
  };
  var MOON_TAG = {
    aries: "\u53CA\u65F6\u56DE\u5E94",
    taurus: "\u7A33\u5B9A\u89E6\u611F",
    gemini: "\u804A\u5F97\u660E\u767D",
    cancer: "\u6E29\u67D4\u966A\u4F34",
    leo: "\u88AB\u91CD\u89C6",
    virgo: "\u4E95\u7136\u6709\u5E8F",
    libra: "\u548C\u8C10\u4F53\u9762",
    scorpio: "\u6DF1\u5EA6\u4FE1\u4EFB",
    sagittarius: "\u81EA\u7531\u7A7A\u95F4",
    capricorn: "\u8E0F\u5B9E\u638C\u63A7",
    aquarius: "\u5141\u8BB8\u4E0D\u540C",
    pisces: "\u60C5\u7EEA\u51FA\u53E3"
  };
  var THEME_OF = {
    sun: "\u6838\u5FC3\u65B9\u5411\u611F",
    moon: "\u60C5\u7EEA\u5B89\u5168\u611F",
    mercury: "\u601D\u7EF4\u8868\u8FBE",
    venus: "\u5173\u7CFB\u5BA1\u7F8E",
    mars: "\u884C\u52A8\u63A8\u8FDB\u529B",
    jupiter: "\u673A\u9047\u89C6\u91CE",
    saturn: "\u89C4\u5219\u7EAA\u5F8B",
    uranus: "\u521B\u65B0\u6539\u53D8\u529B",
    neptune: "\u76F4\u89C9\u60F3\u8C61\u529B",
    pluto: "\u6DF1\u5EA6\u6D1E\u5BDF\u529B"
  };
  var CAREER_FIELD_SHORT = {
    1: "\u4E2A\u4EBA\u4E13\u4E1A\u5F62\u8C61",
    2: "\u6280\u80FD\u53D8\u73B0",
    3: "\u5185\u5BB9\u6C9F\u901A",
    4: "\u5185\u90E8\u6839\u57FA",
    5: "\u4F5C\u54C1\u521B\u610F",
    6: "\u6D41\u7A0B\u4E0E\u7EC6\u8282",
    7: "\u5BA2\u6237\u4E0E\u5546\u52A1\u5408\u4F5C",
    8: "\u6DF1\u5EA6\u7814\u7A76\u4E0E\u8D44\u6E90",
    9: "\u8DE8\u754C\u4E0E\u89C6\u91CE\u62D3\u5C55",
    10: "\u6743\u8D23\u4E0E\u884C\u4E1A\u4F4D\u7F6E",
    11: "\u5E73\u53F0\u4E0E\u56E2\u961F\u8D44\u6E90",
    12: "\u5E55\u540E\u7B56\u5212\u4E0E\u6C89\u6DC0"
  };
  function phaseShort(phase) {
    return phase === "applying" ? "\u80FD\u91CF\u6B63\u8D70\u5411\u6700\u7D27\u70B9" : "\u80FD\u91CF\u5DF2\u8FC7\u672C\u5468\u5CF0\u503C";
  }
  function guidanceText(factsTransits, timeZone) {
    return buildTransitGuidance(factsTransits, timeZone);
  }
  function seedFromFacts(facts) {
    var _a;
    let h = 0;
    for (const p of facts.planets) {
      const s = `${p.body}:${(_a = p.sign) != null ? _a : "x"}`;
      for (let i = 0; i < s.length; i += 1) h = h * 31 + s.charCodeAt(i) >>> 0;
    }
    return h >>> 0;
  }
  function sanitizeHeadlineRefs(refs, facts, analysis) {
    const out = filterAllowedFactReferences(refs, facts, { analysis }).slice(0, 4);
    if (out.length < 2) {
      const extra = facts.planets.filter((p) => p.sign !== null && !out.includes(`planet:${p.body}:sign`)).slice(0, 2 - out.length).map((p) => `planet:${p.body}:sign`);
      out.push(...extra);
    }
    return out;
  }
  function dedupeModuleSummaries(modules, facts, allowDegree) {
    const seen = /* @__PURE__ */ new Set();
    return modules.map((m) => {
      let summary = m.summary;
      if (seen.has(summary)) {
        const extraPlanet = facts.planets.find((p) => p.sign !== null && !m.factReferences.includes(`planet:${p.body}:sign`));
        summary = extraPlanet ? `\u7ED3\u5408${PLANET_CN[extraPlanet.body]}\u843D${signLabel(extraPlanet.sign, extraPlanet.degree, allowDegree)}\u6765\u770B\uFF0C\u4F60\u5728\u300C${m.tags[0]}\u300D\u4E0A\u66F4\u503E\u5411\u4E8E\u5148\u89C2\u5BDF\u518D\u51FA\u624B\u3002` : `\u672C\u6708\u5148\u56F4\u7ED5\u300C${m.tags[0]}\u300D\u505A\u4E00\u4EF6\u5177\u4F53\u7684\u5C0F\u4E8B\uFF0C\u6BD4\u7EA0\u7ED3\u5168\u5C40\u66F4\u6709\u6548\u3002`;
      }
      seen.add(summary);
      return { ...m, summary };
    });
  }
  function filterKeyAspects(copies, facts) {
    const allowed = new Set(facts.aspects.filter((a) => a.stability === "stable").map(aspectRefKey));
    return copies.filter((c) => allowed.has(c.refKey));
  }

  // packages/destiny-engine/src/astrology/zodiac-geometry.ts
  var SIGN_ORDER = [...ZODIAC_ORDER];
  function signOfLongitude(lon) {
    return SIGN_ORDER[Math.floor((lon % 360 + 360) % 360 / 30) % 12];
  }
  function degreeInSign(lon) {
    return (lon % 30 + 30) % 30;
  }
  function separation(a, b) {
    const d = Math.abs(((a - b) % 360 + 360) % 360);
    return d > 180 ? 360 - d : d;
  }
  var ASPECT_IDEAL = {
    conjunction: 0,
    sextile: 60,
    square: 90,
    trine: 120,
    opposition: 180
  };
  function round4(x) {
    return Math.round((x + Number.EPSILON) * 1e4) / 1e4;
  }
  function round3(x) {
    return Math.round(x * 1e3) / 1e3;
  }
  function aspectTypeOf(sep) {
    const types = Object.keys(ASPECT_IDEAL);
    for (const type of types) {
      if (Math.abs(sep - ASPECT_IDEAL[type]) <= ORB_TABLE[type]) return type;
    }
    return null;
  }
  function deriveAspects(longitudes) {
    const bodies = Object.keys(longitudes);
    const aspects = [];
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const sep = separation(longitudes[bodies[i]], longitudes[bodies[j]]);
        const type = aspectTypeOf(sep);
        if (type === null) continue;
        const orb = round4(Math.abs(sep - ASPECT_IDEAL[type]));
        aspects.push({
          source: bodies[i],
          target: bodies[j],
          type,
          orb,
          strength: round3(Math.max(0, Math.min(1, 1 - orb / ORB_TABLE[type]))),
          stability: "stable"
        });
      }
    }
    return aspects;
  }
  function deriveAspectFactsFromRanges(ranges) {
    const types = Object.keys(ASPECT_IDEAL);
    return ranges.flatMap((r) => {
      const type = types.find(
        (t) => r.minSep <= ASPECT_IDEAL[t] + ORB_TABLE[t] && r.maxSep >= ASPECT_IDEAL[t] - ORB_TABLE[t]
      );
      if (type === void 0) return [];
      const stable = r.minSep >= ASPECT_IDEAL[type] - ORB_TABLE[type] && r.maxSep <= ASPECT_IDEAL[type] + ORB_TABLE[type];
      if (!stable) {
        return [{ source: r.source, target: r.target, type, orb: null, strength: null, stability: "unstable" }];
      }
      const orb = round4(Math.abs(r.midSep - ASPECT_IDEAL[type]));
      return [
        {
          source: r.source,
          target: r.target,
          type,
          orb,
          strength: round3(Math.max(0, Math.min(1, 1 - orb / ORB_TABLE[type]))),
          stability: "stable"
        }
      ];
    });
  }
  function placementStability(range) {
    if (signOfLongitude(range.min) !== signOfLongitude(range.max)) return "unstable";
    if (Math.floor(degreeInSign(range.min)) !== Math.floor(degreeInSign(range.max))) return "signOnly";
    return "stable";
  }

  // packages/destiny-engine/src/astrology/form-profile.ts
  var APPROXIMATE_SLOTS = [
    { value: "00:00-03:00", label: "00:00\u201303:00", rangeHint: "00:00 \u81F3 02:59" },
    { value: "03:00-06:00", label: "03:00\u201306:00", rangeHint: "03:00 \u81F3 05:59" },
    { value: "06:00-09:00", label: "06:00\u201309:00", rangeHint: "06:00 \u81F3 08:59" },
    { value: "09:00-12:00", label: "09:00\u201312:00", rangeHint: "09:00 \u81F3 11:59" },
    { value: "12:00-15:00", label: "12:00\u201315:00", rangeHint: "12:00 \u81F3 14:59" },
    { value: "15:00-18:00", label: "15:00\u201318:00", rangeHint: "15:00 \u81F3 17:59" },
    { value: "18:00-21:00", label: "18:00\u201321:00", rangeHint: "18:00 \u81F3 20:59" },
    { value: "21:00-24:00", label: "21:00\u201324:00", rangeHint: "21:00 \u81F3 23:59" }
  ];
  function resolveCivilWallOrNextValid(wall, timezone, disambiguation) {
    const first = resolveLocalWallTime(wall, timezone, { disambiguation });
    if (!first.nonexistent) {
      return { ...first, wall };
    }
    const baseMs = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
    for (let step = 1; step <= 180; step++) {
      const next = new Date(baseMs + step * 6e4);
      const candidate = {
        year: next.getUTCFullYear(),
        month: next.getUTCMonth() + 1,
        day: next.getUTCDate(),
        hour: next.getUTCHours(),
        minute: next.getUTCMinutes()
      };
      const resolved = resolveLocalWallTime(candidate, timezone, { disambiguation });
      if (!resolved.nonexistent) {
        return { ...resolved, wall: candidate };
      }
    }
    return { ...first, wall };
  }
  function isValidBirthDate(date) {
    if (!date) return false;
    const { year, month, day } = date;
    const currentYear = (/* @__PURE__ */ new Date()).getFullYear();
    if (year < 1900 || year > currentYear) return false;
    if (month < 1 || month > 12) return false;
    const dim = new Date(year, month, 0).getDate();
    if (day < 1 || day > dim) return false;
    const d = new Date(year, month - 1, day);
    const today = /* @__PURE__ */ new Date();
    today.setHours(23, 59, 59, 999);
    return d.getTime() <= today.getTime();
  }
  function isoOffset(offsetMinutes) {
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMinutes);
    return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  }
  function pad2(n) {
    return String(n).padStart(2, "0");
  }
  function mapFormToAstroProfile(formData, options = {}) {
    var _a;
    if (!isValidBirthDate(formData.birthDate)) return null;
    const { year, month, day } = formData.birthDate;
    const { name, location } = formData;
    if (location.lat === null || location.lon === null || !location.timezone) return null;
    const disambiguation = formData.localTimeDisambiguation || "first";
    const base = {
      name: name.trim() || null,
      birthDate: { year, month, day },
      city: location.name,
      latitude: location.lat,
      longitude: location.lon,
      timezone: location.timezone,
      tzdbVersion: (_a = options.tzdbVersion) != null ? _a : "browser-intl"
    };
    if (formData.timePrecision === "accurate") {
      const hour = Number(formData.birthTime.hour);
      const minute = Number(formData.birthTime.minute);
      if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        return null;
      }
      const wall = { year, month, day, hour, minute };
      const resolved = resolveLocalWallTime(wall, location.timezone, { disambiguation });
      if (resolved.nonexistent) return null;
      return {
        ...base,
        timePrecision: "accurate",
        birthTime: { hour, minute },
        timeRange: null,
        utcOffsetMinutes: resolved.offsetMinutes,
        localTimeDisambiguation: resolved.ambiguous ? disambiguation : null
      };
    }
    if (formData.timePrecision === "approximate") {
      const slot = APPROXIMATE_SLOTS.find((s) => s.value === formData.approximateSlot);
      if (!slot) return null;
      const [startStr, endStr] = slot.value.split("-");
      const [sh, sm] = startStr.split(":").map(Number);
      const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
      const endWallInput = endStr === "24:00" ? { year: nextDay.getUTCFullYear(), month: nextDay.getUTCMonth() + 1, day: nextDay.getUTCDate(), hour: 0, minute: 0 } : (() => {
        const [eh, em] = endStr.split(":").map(Number);
        return { year, month, day, hour: eh, minute: em };
      })();
      const startRes = resolveCivilWallOrNextValid({ year, month, day, hour: sh, minute: sm }, location.timezone, disambiguation);
      const endRes = resolveCivilWallOrNextValid(endWallInput, location.timezone, disambiguation);
      const toIso = (w, offsetMinutes) => `${w.year}-${pad2(w.month)}-${pad2(w.day)}T${pad2(w.hour)}:${pad2(w.minute)}:00${isoOffset(offsetMinutes)}`;
      return {
        ...base,
        timePrecision: "approximate",
        birthTime: null,
        timeRange: {
          localStart: toIso(startRes.wall, startRes.offsetMinutes),
          localEnd: toIso(endRes.wall, endRes.offsetMinutes),
          timezone: location.timezone
        },
        utcOffsetMinutes: startRes.offsetMinutes,
        localTimeDisambiguation: startRes.ambiguous ? disambiguation : null
      };
    }
    const midnight = resolveCivilWallOrNextValid({ year, month, day, hour: 0, minute: 0 }, location.timezone, disambiguation);
    return {
      ...base,
      timePrecision: "unknown",
      birthTime: null,
      timeRange: null,
      utcOffsetMinutes: midnight.offsetMinutes,
      localTimeDisambiguation: midnight.ambiguous ? disambiguation : null
    };
  }

  // node_modules/.pnpm/@astrologer+ephemera@1.3.0/node_modules/@astrologer/ephemera/ephemeris.mjs
  var Body = Object.freeze({
    Mercury: 0,
    Venus: 1,
    Earth: 2,
    Mars: 3,
    Jupiter: 4,
    Saturn: 5,
    Uranus: 6,
    Neptune: 7,
    Pluto: 8,
    Sun: 9,
    Moon: 10,
    Ceres: 11,
    Pallas: 12,
    Juno: 13,
    Vesta: 14,
    Chiron: 15,
    MeanNode: 16,
    TrueNode: 17,
    MeanLilith: 18,
    OscuLilith: 19,
    // The Hamburg school's Uranian points (Witte, Sieggrün).
    Cupido: 20,
    Hades: 21,
    Zeus: 22,
    Kronos: 23,
    Apollon: 24,
    Admetos: 25,
    Vulkanus: 26,
    Poseidon: 27
  });
  var Ayanamsa = Object.freeze({
    Lahiri: 0,
    FaganBradley: 1,
    Raman: 2,
    Krishnamurti: 3,
    Yukteshwar: 4,
    DeLuce: 5,
    UshaShashi: 6,
    DjwhalKhul: 7,
    JnBhasin: 8,
    BabylonianKugler1: 9,
    BabylonianKugler2: 10,
    BabylonianKugler3: 11,
    BabylonianHuber: 12,
    BabylonianEtaPiscium: 13,
    BabylonianAldebaran: 14,
    Hipparchos: 15,
    Sassanian: 16,
    J2000: 17,
    J1900: 18,
    B1950: 19,
    Suryasiddhanta: 20,
    SuryasiddhantaMeanSun: 21,
    Aryabhata: 22,
    AryabhataMeanSun: 23,
    SsRevati: 24,
    SsCitra: 25,
    Skydram: 26,
    Aryabhata522: 27,
    BabylonianBritton: 28,
    GalacticEquatorFiorenza: 29,
    VettiusValens: 30,
    Lahiri1940: 31,
    LahiriVp285: 32,
    KrishnamurtiSenthilathiban: 33,
    LahiriIcrc: 34,
    TrueCitra: 35,
    TrueRevati: 36,
    TruePushya: 37,
    TrueMula: 38,
    GalacticCenter: 39,
    GalacticCenterBrand: 40,
    GalacticCenterCochrane: 41
  });
  var HouseSystem = Object.freeze({
    WholeSign: 0,
    Equal: 1,
    Porphyry: 2,
    Placidus: 3,
    Koch: 4,
    Regiomontanus: 5,
    Campanus: 6,
    Alcabitius: 7,
    Topocentric: 8,
    Vehlow: 9,
    EqualMC: 10,
    EqualAries: 11,
    Meridian: 12,
    Morinus: 13,
    Carter: 14,
    Horizon: 15,
    Krusinski: 16,
    APC: 17,
    Sripati: 18,
    PullenSD: 19,
    PullenSR: 20,
    Sunshine: 21
  });
  var OrbitMethod = Object.freeze({ Mean: 0, Osculating: 1 });
  var EclipseType = Object.freeze({
    Total: 1,
    Annular: 2,
    Hybrid: 4,
    Partial: 8,
    Penumbral: 16,
    NonCentral: 32
  });
  var RiseEvent = Object.freeze({
    Rise: 0,
    Set: 1,
    UpperTransit: 2,
    LowerTransit: 3
  });
  var RiseFlag = Object.freeze({
    DiscUpper: 0,
    DiscCenter: 1,
    DiscLower: 2,
    NoRefraction: 4
  });
  var DEG = 180 / Math.PI;
  var MINOR_BASE = 1e3;
  function wrapInstance(instance) {
    const e = instance.exports;
    if (e._initialize) e._initialize();
    const OBS = 488;
    const scratch = e.malloc(OBS + 24);
    const obsPtr = scratch + OBS;
    const f64 = (ptr, n) => new Float64Array(e.memory.buffer, ptr, n);
    const i32 = (ptr, n) => new Int32Array(e.memory.buffer, ptr, n);
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const writeObserver = (lonDeg, latDeg, elevationM = 0) => {
      const view = f64(obsPtr, 3);
      view[0] = lonDeg / DEG;
      view[1] = latDeg / DEG;
      view[2] = elevationM;
      return obsPtr;
    };
    const cString = (ptr) => {
      if (!ptr) return "";
      const bytes = new Uint8Array(e.memory.buffer, ptr);
      let end = 0;
      while (bytes[end] !== 0) end++;
      return decoder.decode(bytes.subarray(0, end));
    };
    const withCString = (str, fn) => {
      const bytes = encoder.encode(str + "\0");
      if (bytes.length <= OBS) {
        new Uint8Array(e.memory.buffer, scratch, bytes.length).set(bytes);
        return fn(scratch);
      }
      const p = e.malloc(bytes.length);
      new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
      const out = fn(p);
      e.free(p);
      return out;
    };
    const readPosition = (rc) => {
      if (rc !== 0) return null;
      const [lon, lat, dist, vlon, vlat, vdist] = f64(scratch, 6);
      return {
        longitude: lon * DEG,
        latitude: lat * DEG,
        distance: dist,
        longitudeSpeed: vlon * DEG,
        latitudeSpeed: vlat * DEG,
        distanceSpeed: vdist
      };
    };
    const readSolarEclipse = (rc) => {
      if (rc !== 0) return null;
      const type = i32(scratch, 1)[0];
      const [saros, sarosMember] = i32(scratch + 48, 2);
      const [maximum, gamma, magnitude, lat, lon] = f64(scratch + 8, 5);
      const [
        partialBegin,
        partialEnd,
        centralBegin,
        centralEnd,
        centerLineBegin,
        centerLineEnd,
        coreDiameterKm
      ] = f64(scratch + 56, 7);
      return {
        type,
        maximum,
        gamma,
        magnitude,
        latitude: lat * DEG,
        longitude: lon * DEG,
        saros,
        sarosMember,
        partialBegin,
        partialEnd,
        centralBegin,
        centralEnd,
        centerLineBegin,
        centerLineEnd,
        coreDiameterKm
      };
    };
    const readLocalSolarEclipse = (rc) => {
      if (rc !== 0) return null;
      const type = i32(scratch, 1)[0];
      const [saros, sarosMember] = i32(scratch + 72, 2);
      const [
        maximum,
        firstContact,
        secondContact,
        thirdContact,
        fourthContact,
        magnitude,
        obscuration,
        altitude
      ] = f64(scratch + 8, 8);
      const [azimuth, sunrise, sunset] = f64(scratch + 80, 3);
      const [partialVis, maxVis] = i32(scratch + 104, 2);
      return {
        type,
        maximum,
        firstContact,
        secondContact,
        thirdContact,
        fourthContact,
        magnitude,
        obscuration,
        altitude: altitude * DEG,
        azimuth: azimuth * DEG,
        saros,
        sarosMember,
        sunrise,
        sunset,
        partialVisible: partialVis !== 0,
        maxVisible: maxVis !== 0
      };
    };
    const readLunarEclipse = (rc) => {
      if (rc !== 0) return null;
      const type = i32(scratch, 1)[0];
      const [saros, sarosMember] = i32(scratch + 40, 2);
      const [maximum, gamma, umbralMagnitude, penumbralMagnitude] = f64(scratch + 8, 4);
      const [
        penumbralBegin,
        penumbralEnd,
        partialBegin,
        partialEnd,
        totalBegin,
        totalEnd
      ] = f64(scratch + 48, 6);
      return {
        type,
        maximum,
        gamma,
        umbralMagnitude,
        penumbralMagnitude,
        saros,
        sarosMember,
        penumbralBegin,
        penumbralEnd,
        partialBegin,
        partialEnd,
        totalBegin,
        totalEnd
      };
    };
    const readOccultation = (rc) => {
      if (rc !== 0) return null;
      const [maximum, begin, end, latitude, longitude, gamma] = f64(scratch, 6);
      return { maximum, begin, end, latitude: latitude * DEG, longitude: longitude * DEG, gamma };
    };
    const readLocalOccultation = (rc) => {
      if (rc !== 0) return null;
      const type = i32(scratch, 1)[0];
      const [
        maximum,
        firstContact,
        secondContact,
        thirdContact,
        fourthContact,
        magnitude,
        altitude,
        azimuth,
        sunAltitude
      ] = f64(scratch + 8, 9);
      const [beginVisible, endVisible] = i32(scratch + 80, 2);
      return {
        type,
        maximum,
        firstContact,
        secondContact,
        thirdContact,
        fourthContact,
        magnitude,
        altitude: altitude * DEG,
        azimuth: azimuth * DEG,
        sunAltitude: sunAltitude * DEG,
        beginVisible: beginVisible !== 0,
        endVisible: endVisible !== 0
      };
    };
    return {
      // Load a data file (Uint8Array); returns true on success.
      loadData(bytes) {
        const p = e.malloc(bytes.length);
        new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
        const rc = e.eph_load_data(p, bytes.length);
        e.free(p);
        return rc === 0;
      },
      unloadData: () => e.eph_unload_data(),
      loadEmbedded: () => e.eph_load_embedded() === 0,
      julianDate: (year, month, day) => e.eph_julian_date(year, month, day),
      deltaT: (year) => e.eph_delta_t(year),
      // UT <-> TT, Delta-T taken at the date.
      utToTt: (jdUt) => e.eph_ut_to_tt(jdUt),
      ttToUt: (jdTt) => e.eph_tt_to_ut(jdTt),
      // { year, month, day } with the fraction of the day in day.
      calendarDate(jd) {
        e.eph_calendar_date(jd, scratch, scratch + 4, scratch + 8);
        const [year, month] = i32(scratch, 2);
        return { year, month, day: f64(scratch + 8, 1)[0] };
      },
      // Civil UTC (leap seconds from 1972) to { jdTt, jdUt }; null if invalid.
      utcToJd(year, month, day, hour = 0, minute = 0, second = 0) {
        if (e.eph_utc_to_jd(year, month, day, hour, minute, second, scratch, scratch + 8) !== 0)
          return null;
        const [jdTt, jdUt] = f64(scratch, 2);
        return { jdTt, jdUt };
      },
      tdbMinusTt: (jdTt) => e.eph_tdb_minus_tt(jdTt),
      // seconds
      // Greenwich apparent sidereal time (IAU 2006), degrees.
      siderealTime: (jdUt) => e.eph_sidereal_time(jdUt) * DEG,
      // Equation of time (apparent - mean solar time), minutes; null without data.
      equationOfTime(jdUt) {
        return e.eph_equation_of_time(jdUt, scratch) === 0 ? f64(scratch, 1)[0] * 1440 : null;
      },
      // Mean and true obliquity (IAU 2006) and nutation (IAU 2000B), degrees.
      meanObliquity: (jdTt) => e.eph_mean_obliquity(jdTt) * DEG,
      trueObliquity: (jdTt) => e.eph_true_obliquity(jdTt) * DEG,
      nutation(jdTt) {
        e.eph_nutation(jdTt, scratch, scratch + 8);
        const [dpsi, deps] = f64(scratch, 2);
        return { longitude: dpsi * DEG, obliquity: deps * DEG };
      },
      // Apparent ecliptic -> equatorial (true obliquity), degrees: declination
      // for parallels, right ascension.
      eclipticToEquatorial(lonDeg, latDeg, jdTt) {
        e.eph_ecliptic_to_equatorial(lonDeg / DEG, latDeg / DEG, jdTt, scratch, scratch + 8);
        const [ra, dec] = f64(scratch, 2);
        return { rightAscension: ra * DEG, declination: dec * DEG };
      },
      // Apparent ecliptic + daily speeds -> equatorial RA/Dec + daily speeds (deg, deg/day).
      eclipticToEquatorialSpeed(lonDeg, latDeg, lonSpeedDeg, latSpeedDeg, jdTt) {
        e.eph_ecliptic_to_equatorial_speed(
          lonDeg / DEG,
          latDeg / DEG,
          lonSpeedDeg / DEG,
          latSpeedDeg / DEG,
          jdTt,
          scratch,
          scratch + 8,
          scratch + 16,
          scratch + 24
        );
        const [ra, dec, raSpeed, decSpeed] = f64(scratch, 4);
        return {
          rightAscension: ra * DEG,
          declination: dec * DEG,
          rightAscensionSpeed: raSpeed * DEG,
          declinationSpeed: decSpeed * DEG
        };
      },
      // Atmospheric refraction (degrees) to add to true altitude (Saemundsson 1986).
      refraction(trueAltDeg, { pressureHpa = 1013.25, tempC = 10 } = {}) {
        return e.eph_refraction(trueAltDeg / DEG, pressureHpa, tempC) * DEG;
      },
      // Equatorial RA/Dec -> horizontal { azimuth, altitude } (degrees, Az clockwise from N).
      equatorialToHorizontal(raDeg, decDeg, jdUt, lonDeg, latDeg) {
        const obs = writeObserver(lonDeg, latDeg);
        e.eph_equatorial_to_horizontal(raDeg / DEG, decDeg / DEG, jdUt, obs, scratch, scratch + 8);
        const [azimuth, altitude] = f64(scratch, 2);
        return { azimuth: azimuth * DEG, altitude: altitude * DEG };
      },
      // Topocentric horizontal coordinates { azimuth, altitude, apparentAltitude } (degrees).
      horizontal(body, jdUt, lonDeg, latDeg, elevationM = 0, { pressureHpa = 1013.25, tempC = 10 } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        if (e.eph_horizontal_ut(body, jdUt, obs, pressureHpa, tempC, scratch) !== 0) return null;
        const [azimuth, altitude, apparentAltitude] = f64(scratch, 3);
        return {
          azimuth: azimuth * DEG,
          altitude: altitude * DEG,
          apparentAltitude: apparentAltitude * DEG
        };
      },
      starHorizontal(index, jdUt, lonDeg, latDeg, elevationM = 0, { pressureHpa = 1013.25, tempC = 10 } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        if (e.eph_star_horizontal_ut(index, jdUt, obs, pressureHpa, tempC, scratch) !== 0)
          return null;
        const [azimuth, altitude, apparentAltitude] = f64(scratch, 3);
        return {
          azimuth: azimuth * DEG,
          altitude: altitude * DEG,
          apparentAltitude: apparentAltitude * DEG
        };
      },
      // Next rise, set, or transit after jdUt (UT in and out; null if circumpolar/never rises).
      riseSet(body, event, jdUt, lonDeg, latDeg, elevationM = 0, { flags = 0, horizonAlt = 0, pressureHpa = 1013.25, tempC = 10 } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        return e.eph_rise_set_ut(
          body,
          event,
          jdUt,
          obs,
          flags,
          horizonAlt / DEG,
          pressureHpa,
          tempC,
          scratch
        ) === 0 ? f64(scratch, 1)[0] : null;
      },
      starRiseSet(index, event, jdUt, lonDeg, latDeg, elevationM = 0, { flags = 0, horizonAlt = 0, pressureHpa = 1013.25, tempC = 10 } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        return e.eph_star_rise_set_ut(
          index,
          event,
          jdUt,
          obs,
          flags,
          horizonAlt / DEG,
          pressureHpa,
          tempC,
          scratch
        ) === 0 ? f64(scratch, 1)[0] : null;
      },
      // Apparent geocentric position for a UT Julian date (null if no data).
      position(body, jdUt, { apparent = true } = {}) {
        const fn = apparent ? e.eph_position_apparent_ut : e.eph_position_ut;
        return readPosition(fn(body, jdUt, scratch));
      },
      positionTT(body, jdTt, { apparent = true } = {}) {
        const fn = apparent ? e.eph_position_apparent_tt : e.eph_position_tt;
        return readPosition(fn(body, jdTt, scratch));
      },
      // Heliocentric ecliptic of date { longitude, latitude, distance }; null
      // for the Sun and Moon or without data.
      heliocentric(body, jdTt) {
        if (e.eph_heliocentric_tt(body, jdTt, scratch, scratch + 8, scratch + 16) !== 0) return null;
        const [lon, lat, distance] = f64(scratch, 3);
        return { longitude: lon * DEG, latitude: lat * DEG, distance };
      },
      bodyName: (body) => cString(e.eph_body_name(body)),
      topocentric(body, jdUt, lonDeg, latDeg, elevationM = 0) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        return readPosition(e.eph_position_topocentric_ut(body, jdUt, obs, scratch));
      },
      ascMc(jdUt, lonDeg, latDeg) {
        const obs = writeObserver(lonDeg, latDeg);
        e.eph_asc_mc(jdUt, obs, scratch, scratch + 8);
        const [asc, mc] = f64(scratch, 2);
        return { asc: asc * DEG, mc: mc * DEG };
      },
      houses(jdUt, lonDeg, latDeg, system = HouseSystem.Porphyry) {
        const obs = writeObserver(lonDeg, latDeg);
        const rc = e.eph_houses(jdUt, obs, system, scratch);
        return rc >= 0 ? Array.from(f64(scratch, 12), (c) => c * DEG) : null;
      },
      // houses() plus fallback: true where the system is undefined (Placidus,
      // Koch, Alcabitius inside the polar circles) and Porphyry was used.
      housesInfo(jdUt, lonDeg, latDeg, system = HouseSystem.Porphyry) {
        const obs = writeObserver(lonDeg, latDeg);
        const rc = e.eph_houses(jdUt, obs, system, scratch);
        return rc >= 0 ? { cusps: Array.from(f64(scratch, 12), (c) => c * DEG), fallback: rc === 1 } : null;
      },
      // Asc, MC, ARMC, Vertex, equatorial Ascendant, co-Ascendants, polar
      // Ascendant (degrees).
      houseAngles(jdUt, lonDeg, latDeg) {
        const obs = writeObserver(lonDeg, latDeg);
        e.eph_house_angles(jdUt, obs, scratch);
        const [
          ascendant,
          mc,
          armc,
          vertex,
          equatorialAscendant,
          coAscendantKoch,
          coAscendantMunkasey,
          polarAscendant
        ] = Array.from(f64(scratch, 8), (x) => x * DEG);
        return {
          ascendant,
          mc,
          armc,
          vertex,
          equatorialAscendant,
          coAscendantKoch,
          coAscendantMunkasey,
          polarAscendant
        };
      },
      // House (1.0 .. 12.999) of an ecliptic longitude, cusps from houses().
      housePosition(cusps, lonDeg) {
        const view = f64(scratch, 12);
        for (let i = 0; i < 12; i++) view[i] = cusps[i] / DEG;
        return e.eph_house_position(scratch, lonDeg / DEG);
      },
      // { phaseAngle, phase (0..1), elongation, diameter (degrees), magnitude }.
      phenomena(body, jdTt) {
        if (e.eph_phenomena_tt(body, jdTt, scratch) !== 0) return null;
        const [phaseAngle, phase, elongation, diameter, magnitude] = f64(scratch, 5);
        return {
          phaseAngle: phaseAngle * DEG,
          phase,
          elongation: elongation * DEG,
          diameter: diameter * DEG,
          magnitude
        };
      },
      // Event searches (UT in and out; null if none within maxDays).
      // With { ayanamsa } the longitude is sidereal: the ayanamsa (an Ayanamsa
      // system, or { jdT0, valueAtT0 } in degrees for a custom one) is taken at
      // the crossing itself, for sidereal returns and ingresses.
      longitudeCrossing(body, lonDeg, jdUt, direction = 1, maxDays = 400, { ayanamsa } = {}) {
        const out = scratch;
        if (ayanamsa === void 0)
          return e.eph_longitude_crossing_ut(body, lonDeg / DEG, jdUt, direction, maxDays, out) === 0 ? f64(out, 1)[0] : null;
        const jdTt = e.eph_ut_to_tt(jdUt);
        const rc = typeof ayanamsa === "number" ? e.eph_longitude_crossing_sidereal(body, lonDeg / DEG, ayanamsa, jdTt, direction, maxDays, out) : e.eph_longitude_crossing_sidereal_custom(
          body,
          lonDeg / DEG,
          ayanamsa.jdT0,
          ayanamsa.valueAtT0 / DEG,
          jdTt,
          direction,
          maxDays,
          out
        );
        if (rc !== 0) return null;
        const tt = f64(out, 1)[0];
        return e.eph_tt_to_ut(tt);
      },
      // Planetary nodes and apsides: the orbit's elements (degrees, AU) and its
      // ascending/descending nodes, perihelion and aphelion as points, each
      // heliocentric and geocentric.  null if unsupported or without data.
      orbit(body, jdTt, method = OrbitMethod.Mean) {
        const rc = e.eph_orbit_tt(body, jdTt, method, scratch);
        if (rc !== 0) return null;
        const [semiMajorAxis, eccentricity, inclination, node, perihelion] = f64(scratch, 5);
        const point = (offset) => {
          const [lon, lat, dist, vlon, vlat, vdist] = f64(scratch + offset, 6);
          return {
            longitude: lon * DEG,
            latitude: lat * DEG,
            distance: dist,
            longitudeSpeed: vlon * DEG,
            latitudeSpeed: vlat * DEG,
            distanceSpeed: vdist
          };
        };
        const set = (base) => ({
          ascendingNode: point(base),
          descendingNode: point(base + 48),
          perihelion: point(base + 96),
          aphelion: point(base + 144)
        });
        return {
          semiMajorAxis,
          eccentricity,
          inclination: inclination * DEG,
          node: node * DEG,
          perihelion: perihelion * DEG,
          heliocentric: set(40),
          geocentric: set(232)
        };
      },
      // Heliocentric longitude crossing (TT in and out).
      heliocentricCrossing(body, lonDeg, jdTt, direction = 1, maxDays = 4e4, { ayanamsa } = {}) {
        const rc = ayanamsa === void 0 ? e.eph_heliocentric_crossing(body, lonDeg / DEG, jdTt, direction, maxDays, scratch) : typeof ayanamsa === "number" ? e.eph_heliocentric_crossing_sidereal(
          body,
          lonDeg / DEG,
          ayanamsa,
          jdTt,
          direction,
          maxDays,
          scratch
        ) : e.eph_heliocentric_crossing_sidereal_custom(
          body,
          lonDeg / DEG,
          ayanamsa.jdT0,
          ayanamsa.valueAtT0 / DEG,
          jdTt,
          direction,
          maxDays,
          scratch
        );
        return rc === 0 ? f64(scratch, 1)[0] : null;
      },
      // TT in and out: { jd, node: 'ascending' | 'descending', longitude }.
      nodeCrossing(body, jdTt, direction = 1, maxDays = 40) {
        const rc = e.eph_node_crossing(body, jdTt, direction, maxDays, scratch, scratch + 8);
        if (rc < 1) return null;
        const [jd, lon] = f64(scratch, 2);
        return { jd, node: rc === 1 ? "ascending" : "descending", longitude: lon * DEG };
      },
      // TT in and out: { jd, turns: 'retrograde' | 'direct' }.
      station(body, jdTt, direction = 1, maxDays = 800) {
        const rc = e.eph_station(body, jdTt, direction, maxDays, scratch);
        return rc < 1 ? null : { jd: f64(scratch, 1)[0], turns: rc === 1 ? "retrograde" : "direct" };
      },
      // Eclipses (TT Julian days in and out, or UT for *UT variants; 0 marks a
      // phase that does not occur; null if not found).  type: EclipseType flags.
      solarEclipse(jdTt, direction = 1) {
        return readSolarEclipse(e.eph_solar_eclipse_next(jdTt, direction, scratch));
      },
      solarEclipseUT(jdUt, direction = 1) {
        return readSolarEclipse(e.eph_solar_eclipse_next_ut(jdUt, direction, scratch));
      },
      // The next/previous solar eclipse seen from a place (skips wholly
      // below-horizon eclipses by default; pass { includeBelowHorizon: true }
      // to include them).
      solarEclipseLocal(jdTt, lonDeg, latDeg, elevationM = 0, direction = 1, { includeBelowHorizon = false } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        const flags = includeBelowHorizon ? 1 : 0;
        return readLocalSolarEclipse(e.eph_solar_eclipse_local(jdTt, obs, direction, flags, scratch));
      },
      solarEclipseLocalUT(jdUt, lonDeg, latDeg, elevationM = 0, direction = 1, { includeBelowHorizon = false } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        const flags = includeBelowHorizon ? 1 : 0;
        return readLocalSolarEclipse(e.eph_solar_eclipse_local_ut(jdUt, obs, direction, flags, scratch));
      },
      // Where the shadow axis meets the Earth at jdTt: { latitude, longitude,
      // coreDiameterKm }, or null if it misses.
      solarEclipseWhere(jdTt) {
        if (e.eph_solar_eclipse_where(jdTt, scratch, scratch + 8, scratch + 16) !== 0)
          return null;
        const [lat, lon, coreDiameterKm] = f64(scratch, 3);
        return { latitude: lat * DEG, longitude: lon * DEG, coreDiameterKm };
      },
      solarEclipseWhereUT(jdUt) {
        if (e.eph_solar_eclipse_where_ut(jdUt, scratch, scratch + 8, scratch + 16) !== 0)
          return null;
        const [lat, lon, coreDiameterKm] = f64(scratch, 3);
        return { latitude: lat * DEG, longitude: lon * DEG, coreDiameterKm };
      },
      // The eclipse seen from a place at an instant: { type (0: none),
      // magnitude, obscuration, altitude, azimuth }.
      solarEclipseHow(jdTt, lonDeg, latDeg, elevationM = 0) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        if (e.eph_solar_eclipse_how(jdTt, obs, scratch) !== 0) return null;
        const type = i32(scratch, 1)[0];
        const [magnitude, obscuration, altitude, azimuth] = f64(scratch + 8, 4);
        return { type, magnitude, obscuration, altitude: altitude * DEG, azimuth: azimuth * DEG };
      },
      solarEclipseHowUT(jdUt, lonDeg, latDeg, elevationM = 0) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        if (e.eph_solar_eclipse_how_ut(jdUt, obs, scratch) !== 0) return null;
        const type = i32(scratch, 1)[0];
        const [magnitude, obscuration, altitude, azimuth] = f64(scratch + 8, 4);
        return { type, magnitude, obscuration, altitude: altitude * DEG, azimuth: azimuth * DEG };
      },
      lunarEclipse(jdTt, direction = 1) {
        return readLunarEclipse(e.eph_lunar_eclipse_next(jdTt, direction, scratch));
      },
      lunarEclipseUT(jdUt, direction = 1) {
        return readLunarEclipse(e.eph_lunar_eclipse_next_ut(jdUt, direction, scratch));
      },
      // When the Moon hides a planet, or a star (starFind's index); UT in and
      // out; null if it does not within maxDays.
      occultation(body, jdUt, direction = 1, maxDays = 7300) {
        return readOccultation(e.eph_occultation_next_ut(body, jdUt, direction, maxDays, scratch));
      },
      starOccultation(index, jdUt, direction = 1, maxDays = 7300) {
        return readOccultation(e.eph_star_occultation_next_ut(index, jdUt, direction, maxDays, scratch));
      },
      // Seen from a place, with the contacts.
      occultationLocal(body, jdUt, lonDeg, latDeg, elevationM = 0, direction = 1, maxDays = 7300, { includeBelowHorizon = false } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        return readLocalOccultation(e.eph_occultation_local_ut(
          body,
          jdUt,
          obs,
          direction,
          maxDays,
          includeBelowHorizon ? 1 : 0,
          scratch
        ));
      },
      starOccultationLocal(index, jdUt, lonDeg, latDeg, elevationM = 0, direction = 1, maxDays = 7300, { includeBelowHorizon = false } = {}) {
        const obs = writeObserver(lonDeg, latDeg, elevationM);
        return readLocalOccultation(e.eph_star_occultation_local_ut(
          index,
          jdUt,
          obs,
          direction,
          maxDays,
          includeBelowHorizon ? 1 : 0,
          scratch
        ));
      },
      // Minor planets (load a minor-planet file such as eph-minor.bin): the
      // body id for "433", "Eros" or "433 Eros" (usable with position(),
      // searches, phenomena, orbit()), or null.
      minorBody(name) {
        const i = withCString(name, (p) => e.eph_minor_find(p));
        return i < 0 ? null : MINOR_BASE + i;
      },
      minorCount: () => e.eph_minor_count(),
      // { body, number, name } of each loaded minor planet.
      minorList() {
        const n = e.eph_minor_count(), out = [];
        for (let i = 0; i < n; i++)
          out.push({
            body: MINOR_BASE + i,
            number: e.eph_minor_number(i),
            name: cString(e.eph_minor_name(i))
          });
        return out;
      },
      // Fixed stars (load eph-stars.bin): index by name, "alf Leo" or "HIP n".
      starFind(name) {
        return withCString(name, (p) => e.eph_star_find(p));
      },
      // Listing the catalogue: indices 0 .. starCount() - 1.
      starCount: () => e.eph_star_count(),
      starName: (index) => cString(e.eph_star_name(index)),
      // "Regulus"
      starDesignation: (index) => cString(e.eph_star_designation(index)),
      // "alf Leo" or ""
      starMagnitude: (index) => e.eph_star_magnitude(index),
      // V
      starPosition(index, jdUt) {
        return readPosition(e.eph_star_position_apparent_ut(index, jdUt, scratch));
      },
      ayanamsa: (system, jdTt) => e.eph_ayanamsa(system, jdTt) * DEG,
      ayanamsaCustom: (jdT0, valueDegT0, jdTt) => e.eph_ayanamsa_custom(jdT0, valueDegT0 / DEG, jdTt) * DEG,
      ayanamsaLahiri: (jdTt) => e.eph_ayanamsa_lahiri(jdTt) * DEG,
      ayanamsaName: (system) => cString(e.eph_ayanamsa_name(system)),
      // The linked library's version, e.g. "1.0.0".
      version: () => cString(e.eph_version()),
      // Utilities (degrees).
      midpoint: (aDeg, bDeg) => e.eph_midpoint(aDeg / DEG, bDeg / DEG) * DEG,
      // { sign (0 = Aries .. 11), degrees, minutes, seconds } within the sign.
      splitLongitude(lonDeg) {
        e.eph_split_longitude(lonDeg / DEG, scratch, scratch + 4, scratch + 8, scratch + 16);
        const [sign, degrees, minutes] = i32(scratch, 3);
        return { sign, degrees, minutes, seconds: f64(scratch + 16, 1)[0] };
      }
    };
  }
  function fromWasmSync(source) {
    const mod = source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source);
    return wrapInstance(new WebAssembly.Instance(mod, {}));
  }

  // packages/destiny-engine/android/ephemera-shim.mjs
  function createEphemeraSync(options = {}) {
    const moduleName = options.module || "1as";
    const registry = globalThis.__SPIKE_EPHEMERA_WASM__ || {};
    const bytes = registry[moduleName];
    if (!bytes) {
      throw new Error("\u3010\u5B89\u5353\u6253\u5305\u3011\u672A\u6CE8\u5165\u661F\u5386 WASM \u5B57\u8282\uFF1A" + moduleName);
    }
    const eph = fromWasmSync(new Uint8Array(bytes));
    for (const data of options.data || []) {
      if (typeof data === "string") {
        throw new Error("\u3010\u5B89\u5353\u6253\u5305\u3011\u7EAF JS \u73AF\u5883\u65E0\u6CD5\u4ECE\u5305\u5185\u8BFB\u53D6\u661F\u5386\u6570\u636E\u6587\u4EF6\uFF1A" + data + "\uFF0C\u9700\u7531\u5BBF\u4E3B\u6CE8\u5165\u5B57\u8282");
      }
      if (!eph.loadData(data)) {
        throw new Error("\u3010\u5B89\u5353\u6253\u5305\u3011\u65E0\u6CD5\u52A0\u8F7D\u661F\u5386\u6570\u636E\uFF1A" + typeof data);
      }
    }
    return eph;
  }

  // packages/destiny-engine/src/astrology/chart-engine.ts
  var ENGINE_VERSION = "astro-engine-2.0.0+ephemera1.3.0";
  var BODY_ORDER = [
    "sun",
    "moon",
    "mercury",
    "venus",
    "mars",
    "jupiter",
    "saturn",
    "uranus",
    "neptune",
    "pluto"
  ];
  var APPROXIMATE_SAMPLE_STEP_MINUTES = 10;
  var UNKNOWN_SAMPLE_STEP_MINUTES = 20;
  var DAY_MS = 864e5;
  var HOUR_MS = 36e5;
  var MINUTE_MS = 6e4;
  var ephemerisInstance = null;
  function getEphemeris() {
    if (!ephemerisInstance) {
      ephemerisInstance = createEphemeraSync({ module: "1as-chiron" });
    }
    return ephemerisInstance;
  }
  var EPHEMERIS_BODY = {
    mercury: Body.Mercury,
    venus: Body.Venus,
    mars: Body.Mars,
    jupiter: Body.Jupiter,
    saturn: Body.Saturn,
    uranus: Body.Uranus,
    neptune: Body.Neptune,
    pluto: Body.Pluto,
    sun: Body.Sun,
    moon: Body.Moon
  };
  function jdUtOf(utcMs) {
    const date = new Date(utcMs);
    const eph = getEphemeris();
    const result = eph.utcToJd(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds() + date.getUTCMilliseconds() / 1e3
    );
    if (!result) throw new Error("\u661F\u5386\u5112\u7565\u65E5\u6362\u7B97\u5931\u8D25");
    return result.jdUt;
  }
  function bodyPositionAt(utcMs, body) {
    const pos = getEphemeris().position(EPHEMERIS_BODY[body], jdUtOf(utcMs));
    if (!pos) throw new Error("\u661F\u5386\u672A\u80FD\u8FD4\u56DE\u884C\u661F\u4F4D\u7F6E");
    const longitude = (pos.longitude % 360 + 360) % 360;
    return { longitude: round4(longitude), retrograde: Math.sign(pos.longitudeSpeed) === -1 };
  }
  function extraPointPositionsAt(utcMs) {
    const eph = getEphemeris();
    const jd = jdUtOf(utcMs);
    const chironPos = eph.position(Body.Chiron, jd);
    const nodePos = eph.position(Body.TrueNode, jd);
    if (!chironPos || !nodePos) throw new Error("\u661F\u5386\u672A\u80FD\u8FD4\u56DE\u8865\u5145\u661F\u70B9\u4F4D\u7F6E");
    const nnLon = (nodePos.longitude % 360 + 360) % 360;
    return {
      chiron: { longitude: chironPos.longitude % 360, retrograde: Math.sign(chironPos.longitudeSpeed) === -1 },
      northNode: { longitude: nnLon, retrograde: Math.sign(nodePos.longitudeSpeed) === -1 },
      southNode: { longitude: (nnLon + 180) % 360, retrograde: Math.sign(nodePos.longitudeSpeed) === -1 }
    };
  }
  function resolveHousesAt(utcMs, latitude, longitude) {
    const eph = getEphemeris();
    const jd = jdUtOf(utcMs);
    const angles = eph.ascMc(jd, longitude, latitude);
    const placidus = eph.housesInfo(jd, longitude, latitude, HouseSystem.Placidus);
    if (!placidus) throw new Error("\u661F\u5386\u672A\u80FD\u8FD4\u56DE\u5BAB\u4F4D\u4FE1\u606F");
    if (!placidus.fallback && placidusCuspsValid(placidus.cusps)) {
      return {
        houseSystem: "placidus",
        cusps: placidus.cusps.map((c) => (c % 360 + 360) % 360),
        asc: round4(angles.asc % 360),
        mc: round4(angles.mc % 360)
      };
    }
    const whole = eph.houses(jd, longitude, latitude, HouseSystem.WholeSign);
    const ascSignIndex = Math.floor((angles.asc % 360 + 360) % 360 / 30) % 12;
    const cusps = whole && whole.length === 12 ? whole.map((c) => (c % 360 + 360) % 360) : Array.from({ length: 12 }, (_, i) => (ascSignIndex * 30 + i * 30) % 360);
    return {
      houseSystem: "whole-sign",
      cusps,
      asc: round4(angles.asc % 360),
      mc: round4(angles.mc % 360)
    };
  }
  function houseNumberAt(cusps, longitude) {
    const eph = getEphemeris();
    const raw = eph.housePosition(cusps, (longitude % 360 + 360) % 360);
    if (!Number.isFinite(raw) || raw < 1) return 1;
    return Math.min(12, Math.max(1, Math.floor(raw)));
  }
  function snapshotAt(utcMs, latitude, longitude, withHouses) {
    const longitudes = {};
    const retrograde = {};
    for (const body of BODY_ORDER) {
      const pos = bodyPositionAt(utcMs, body);
      longitudes[body] = pos.longitude;
      retrograde[body] = pos.retrograde;
    }
    const extra = extraPointPositionsAt(utcMs);
    let resolvedHouses = null;
    let houseOf = null;
    if (withHouses) {
      resolvedHouses = resolveHousesAt(utcMs, latitude, longitude);
      houseOf = {};
      for (const body of BODY_ORDER) {
        houseOf[body] = houseNumberAt(resolvedHouses.cusps, longitudes[body]);
      }
    }
    return {
      utcMs,
      longitudes,
      retrograde,
      extraLongitudes: { chiron: extra.chiron.longitude, northNode: extra.northNode.longitude, southNode: extra.southNode.longitude },
      extraRetrograde: { chiron: extra.chiron.retrograde, northNode: extra.northNode.retrograde, southNode: extra.southNode.retrograde },
      resolvedHouses,
      houseOf
    };
  }
  function placidusCuspsValid(cusps) {
    if (!cusps || cusps.length !== 12) return false;
    if (cusps.some((cusp) => !Number.isFinite(cusp))) return false;
    let previous = cusps[0];
    let total = 0;
    for (let i = 1; i < 12; i++) {
      let cusp = cusps[i];
      while (cusp <= previous) cusp += 360;
      const span = cusp - previous;
      if (span <= 0 || span > 180) return false;
      total += span;
      previous = cusp;
    }
    return total < 360;
  }
  function resolveProfileInstant(profile) {
    if (!profile.birthTime) {
      throw new Error("\u51C6\u786E\u5230\u5206\u949F\u7684\u51FA\u751F\u6863\u6848\u5FC5\u987B\u5E26\u51FA\u751F\u65F6\u523B");
    }
    return resolveLocalWallTime(
      { ...profile.birthDate, hour: profile.birthTime.hour, minute: profile.birthTime.minute },
      profile.timezone,
      {
        disambiguation: profile.localTimeDisambiguation,
        preferredOffsetMinutes: profile.localTimeDisambiguation ? null : profile.utcOffsetMinutes
      }
    );
  }
  function resolveProfileInterval(profile) {
    if (!profile.timeRange) {
      throw new Error("\u7EA6\u65F6\u51FA\u751F\u6863\u6848\u5FC5\u987B\u5E26\u672C\u5730\u533A\u95F4");
    }
    const start = resolveLocalWallTime(parseLocalWallClock(profile.timeRange.localStart), profile.timeRange.timezone, {
      disambiguation: profile.localTimeDisambiguation,
      preferredOffsetMinutes: profile.utcOffsetMinutes
    });
    const end = resolveLocalWallTime(parseLocalWallClock(profile.timeRange.localEnd), profile.timeRange.timezone, {
      disambiguation: profile.localTimeDisambiguation,
      preferredOffsetMinutes: profile.utcOffsetMinutes
    });
    if (end.utcMs < start.utcMs) {
      throw new Error("\u7EA6\u65F6\u533A\u95F4\u975E\u6CD5\uFF1A\u7ED3\u675F\u65F6\u523B\u65E9\u4E8E\u5F00\u59CB\u65F6\u523B");
    }
    return { startMs: start.utcMs, endMs: end.utcMs };
  }
  function resolveProfileCivilDay(profile) {
    const { year, month, day } = profile.birthDate;
    const start = resolveLocalWallTime({ year, month, day, hour: 0, minute: 0 }, profile.timezone, {
      disambiguation: profile.localTimeDisambiguation,
      preferredOffsetMinutes: profile.utcOffsetMinutes
    });
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    const end = resolveLocalWallTime(
      { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 0, minute: 0 },
      profile.timezone,
      { disambiguation: profile.localTimeDisambiguation, preferredOffsetMinutes: profile.utcOffsetMinutes }
    );
    return { startMs: start.utcMs, endMs: end.utcMs };
  }
  function sampleInstants(startMs, endMs, stepMinutes) {
    const step = stepMinutes * 6e4;
    const duration = endMs - startMs;
    const count = Math.max(2, Math.ceil(duration / step));
    const instants = [];
    for (let i = 0; i < count; i++) {
      instants.push(startMs + i * duration / count);
    }
    instants.push(endMs);
    return instants;
  }
  function unwrapSeries(values) {
    const unwrapped = [values[0]];
    for (let i = 1; i < values.length; i++) {
      let value = values[i];
      while (value < unwrapped[i - 1] - 180) value += 360;
      while (value > unwrapped[i - 1] + 180) value -= 360;
      unwrapped.push(value);
    }
    return unwrapped;
  }
  function rangeOfSeries(values) {
    const unwrapped = unwrapSeries(values);
    return { min: Math.min(...unwrapped), max: Math.max(...unwrapped) };
  }
  function unanimousHouse(houses) {
    const first = houses[0];
    if (first == null) return null;
    return houses.every((h) => h === first) ? first : null;
  }
  function hiddenAngle(point) {
    return { point, sign: null, degree: null, longitude: null, stability: "unstable" };
  }
  function visibleAngle(point, longitude) {
    return {
      point,
      sign: signOfLongitude(longitude),
      degree: round4(degreeInSign(longitude)),
      longitude: round4(longitude),
      stability: "stable"
    };
  }
  function hiddenStatus(reason, detail) {
    return { displayable: false, reason, detail };
  }
  function wholeSignHouses(ascSign) {
    const ascIndex = SIGN_ORDER.indexOf(ascSign);
    return Array.from({ length: 12 }, (_, i) => ({
      number: i + 1,
      sign: SIGN_ORDER[(ascIndex + i) % 12],
      cuspDegree: 0,
      stability: "stable"
    }));
  }
  function placidusHouses(cusps) {
    return cusps.map((cusp, i) => ({
      number: i + 1,
      sign: signOfLongitude(cusp),
      cuspDegree: round4(degreeInSign(cusp)),
      stability: "stable"
    }));
  }
  function revisionOf(profile) {
    var _a;
    const canonical = [
      profile.birthDate.year,
      profile.birthDate.month,
      profile.birthDate.day,
      profile.timePrecision,
      profile.birthTime ? `${profile.birthTime.hour}:${profile.birthTime.minute}` : "-",
      profile.timeRange ? `${profile.timeRange.localStart}~${profile.timeRange.localEnd}` : "-",
      profile.city,
      profile.latitude,
      profile.longitude,
      profile.timezone,
      (_a = profile.localTimeDisambiguation) != null ? _a : "-"
      // qa-mutate-ignore: 类型仅 'first'|'second'|null，无空串等 falsy 值，?? 与 || 结果恒等
    ].join("|");
    let hash = 2166136261;
    for (let i = 0; i < canonical.length; i++) {
      hash ^= canonical.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return `astro-${hash.toString(16).padStart(8, "0")}`;
  }
  function assembleFacts(profile, calculatedAt, transits, parts) {
    return {
      zodiacSystem: "tropical",
      calculatedAt,
      timezone: profile.timezone,
      engineVersion: ENGINE_VERSION,
      orbTableVersion: ORB_TABLE_VERSION,
      calculationRevision: revisionOf(profile),
      transits,
      ...parts
    };
  }
  var EXTRA_POINT_LABELS = {
    chiron: "\u51EF\u9F99",
    northNode: "\u5317\u4EA4\u70B9",
    southNode: "\u5357\u4EA4\u70B9"
  };
  function buildAccurateExtraPoints(snapshot) {
    const resolved = snapshot.resolvedHouses;
    const cusps = resolved.cusps;
    const buildOne = (point) => ({
      point,
      longitude: snapshot.extraLongitudes[point],
      sign: signOfLongitude(snapshot.extraLongitudes[point]),
      degreeInSign: round4(degreeInSign(snapshot.extraLongitudes[point])),
      house: houseNumberAt(cusps, snapshot.extraLongitudes[point]),
      retrograde: snapshot.extraRetrograde[point],
      stability: "stable",
      label: EXTRA_POINT_LABELS[point]
    });
    return { chiron: buildOne("chiron"), northNode: buildOne("northNode"), southNode: buildOne("southNode") };
  }
  function buildAccurateFacts(profile, snapshot, calculatedAt, transits) {
    const resolved = snapshot.resolvedHouses;
    const usePlacidus = resolved.houseSystem === "placidus" && placidusCuspsValid(resolved.cusps);
    const ascSign = signOfLongitude(resolved.asc);
    const houses = usePlacidus ? placidusHouses(resolved.cusps) : wholeSignHouses(ascSign);
    const houseSystem = usePlacidus ? "placidus" : "whole-sign";
    const planets = BODY_ORDER.map((body) => {
      const longitude = snapshot.longitudes[body];
      return {
        body,
        sign: signOfLongitude(longitude),
        degree: round4(degreeInSign(longitude)),
        house: snapshot.houseOf[body],
        retrograde: snapshot.retrograde[body],
        stability: "stable"
      };
    });
    const fallbackNote = usePlacidus ? null : `\u51FA\u751F\u5730\u7EAC\u5EA6\u8F83\u9AD8\uFF08${profile.latitude.toFixed(2)}\xB0\uFF09\uFF0C\u666E\u62C9\u897F\u5FB7\u5236\u5BAB\u4F4D\u5728\u8BE5\u65F6\u523B\u4E0D\u53EF\u7528\uFF0C\u5DF2\u56DE\u9000\u6574\u5BAB\u5236\uFF08ADR-0095\uFF09`;
    return assembleFacts(profile, calculatedAt, transits, {
      houseSystem,
      dataCompleteness: "with-houses",
      planets,
      extraPoints: buildAccurateExtraPoints(snapshot),
      angles: {
        ascendant: visibleAngle("ascendant", resolved.asc),
        midheaven: visibleAngle("midheaven", resolved.mc)
      },
      houses,
      aspects: deriveAspects(snapshot.longitudes),
      factStability: {
        angles: { displayable: true, reason: null, detail: null },
        houses: usePlacidus ? { displayable: true, reason: null, detail: null } : { displayable: true, reason: null, detail: fallbackNote },
        placements: Object.fromEntries(
          BODY_ORDER.map((body) => [body, { displayable: true, reason: null, detail: null }])
        ),
        aspects: { displayable: true, reason: null, detail: null },
        note: fallbackNote
      }
    });
  }
  function sampleFacts(profile, interval, options) {
    const instants = sampleInstants(interval.startMs, interval.endMs, options.stepMinutes);
    const snapshots = instants.map(
      (utcMs) => snapshotAt(utcMs, profile.latitude, profile.longitude, options.withAngles)
    );
    const midpoint = snapshotAt(
      (interval.startMs + interval.endMs) / 2,
      profile.latitude,
      profile.longitude,
      options.withAngles
    );
    const rangeByBody = {};
    for (const body of BODY_ORDER) {
      rangeByBody[body] = rangeOfSeries(snapshots.map((s) => s.longitudes[body]));
    }
    const ascRange = rangeOfSeries(snapshots.map((s) => {
      var _a, _b;
      return (_b = (_a = s.resolvedHouses) == null ? void 0 : _a.asc) != null ? _b : 0;
    }));
    const mcRange = rangeOfSeries(snapshots.map((s) => {
      var _a, _b;
      return (_b = (_a = s.resolvedHouses) == null ? void 0 : _a.mc) != null ? _b : 0;
    }));
    const anglesStable = options.withAngles && placementStability(ascRange) === "stable" && placementStability(mcRange) === "stable";
    const representative = snapshots[0];
    let houseSystem = null;
    let houses = [];
    if (anglesStable) {
      const usePlacidus = representative.resolvedHouses.houseSystem === "placidus";
      houseSystem = usePlacidus ? "placidus" : "whole-sign";
      if (usePlacidus) {
        houses = representative.resolvedHouses.cusps.map((cusp, i) => ({
          number: i + 1,
          sign: signOfLongitude(cusp),
          cuspDegree: round4(degreeInSign(cusp)),
          stability: "stable"
        }));
      } else {
        houses = wholeSignHouses(signOfLongitude(representative.resolvedHouses.asc));
      }
    }
    const planets = BODY_ORDER.map((body) => {
      const range = rangeByBody[body];
      const stability = placementStability(range);
      const retrogradeSeries = snapshots.map((s) => s.retrograde[body]);
      const retrogradeStable = retrogradeSeries.every((flag) => flag === retrogradeSeries[0]);
      const sign = stability === "unstable" ? null : signOfLongitude(range.min);
      return {
        body,
        sign,
        degree: options.showDegrees && stability === "stable" ? Math.floor(degreeInSign(range.min)) : null,
        house: anglesStable ? unanimousHouse(snapshots.map((s) => {
          var _a, _b;
          return (_b = (_a = s.houseOf) == null ? void 0 : _a[body]) != null ? _b : null;
        })) : null,
        retrograde: sign === null || !retrogradeStable ? null : retrogradeSeries[0],
        stability
      };
    });
    const buildExtraOne = (point) => {
      const range = rangeOfSeries(snapshots.map((s) => s.extraLongitudes[point]));
      const stability = placementStability(range);
      const retrogradeSeries = snapshots.map((s) => s.extraRetrograde[point]);
      const retrogradeStable = retrogradeSeries.every((flag) => flag === retrogradeSeries[0]);
      const sign = stability === "unstable" ? null : signOfLongitude(range.min);
      return {
        point,
        longitude: stability === "unstable" ? null : round4(snapshots[0].extraLongitudes[point]),
        sign,
        degreeInSign: options.showDegrees && stability === "stable" ? Math.floor(degreeInSign(range.min)) : null,
        house: anglesStable ? unanimousHouse(snapshots.map((s) => houseNumberAt(s.resolvedHouses.cusps, s.extraLongitudes[point]))) : null,
        retrograde: sign === null || !retrogradeStable ? null : retrogradeSeries[0],
        stability,
        label: EXTRA_POINT_LABELS[point]
      };
    };
    const extraPoints = {
      chiron: buildExtraOne("chiron"),
      northNode: buildExtraOne("northNode"),
      southNode: buildExtraOne("southNode")
    };
    const planetByBody = new Map(planets.map((p) => [p.body, p]));
    const aspectRanges = [];
    for (let i = 0; i < BODY_ORDER.length; i++) {
      for (let j = i + 1; j < BODY_ORDER.length; j++) {
        const source = BODY_ORDER[i];
        const target = BODY_ORDER[j];
        if (planetByBody.get(source).sign === null || planetByBody.get(target).sign === null) continue;
        const separations = snapshots.map((s) => separation(s.longitudes[source], s.longitudes[target]));
        aspectRanges.push({
          source,
          target,
          minSep: round4(Math.min(...separations)),
          maxSep: round4(Math.max(...separations)),
          midSep: round4(separation(midpoint.longitudes[source], midpoint.longitudes[target]))
        });
      }
    }
    const aspects = deriveAspectFactsFromRanges(aspectRanges);
    return {
      planets,
      extraPoints,
      angles: anglesStable ? {
        ascendant: visibleAngle("ascendant", representative.resolvedHouses.asc),
        midheaven: visibleAngle("midheaven", representative.resolvedHouses.mc)
      } : { ascendant: hiddenAngle("ascendant"), midheaven: hiddenAngle("midheaven") },
      anglesStable,
      houses,
      houseSystem,
      aspects,
      stableAspectCount: aspects.filter((a) => a.stability === "stable").length
    };
  }
  var TRANSIT_THEME = {
    sun: "\u81EA\u6211\u8868\u8FBE\u4E0E\u6D3B\u529B",
    moon: "\u60C5\u7EEA\u4E0E\u65E5\u5E38\u8282\u594F",
    mercury: "\u6C9F\u901A\u4E0E\u601D\u8003",
    venus: "\u5173\u7CFB\u4E0E\u5BA1\u7F8E",
    mars: "\u884C\u52A8\u4E0E\u51B2\u52B2",
    jupiter: "\u6269\u5F20\u4E0E\u673A\u4F1A",
    saturn: "\u8D23\u4EFB\u4E0E\u7ED3\u6784",
    uranus: "\u53D8\u5316\u4E0E\u7A81\u7834",
    neptune: "\u611F\u53D7\u4E0E\u60F3\u8C61",
    pluto: "\u8F6C\u5316\u4E0E\u6DF1\u5EA6"
  };
  var ASPECT_TONE = {
    conjunction: "\u878D\u5408\u53E0\u52A0",
    sextile: "\u987A\u52BF\u534F\u4F5C",
    square: "\u6469\u64E6\u78E8\u5408",
    trine: "\u987A\u6D41\u63A8\u8FDB",
    opposition: "\u62C9\u626F\u5E73\u8861"
  };
  function addCalendarDays(date, days) {
    const next = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
    return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
  }
  function startOfNaturalWeekLocal(timezone, at) {
    const wall = wallClockAt(timezone, at);
    const dayIndex = Math.floor(Date.UTC(wall.year, wall.month - 1, wall.day) / DAY_MS);
    const weekday = ((dayIndex + 4) % 7 + 7) % 7;
    const daysSinceMonday = (weekday + 6) % 7;
    const monday = addCalendarDays({ year: wall.year, month: wall.month, day: wall.day }, -daysSinceMonday);
    const nextMonday = addCalendarDays(monday, 7);
    const start = resolveLocalWallTime({ ...monday, hour: 0, minute: 0 }, timezone, { disambiguation: "first" });
    const end = resolveLocalWallTime({ ...nextMonday, hour: 0, minute: 0 }, timezone, { disambiguation: "first" });
    return { startMs: start.utcMs, endMs: end.utcMs };
  }
  function transitOrbLimit(body) {
    if (body === "moon") return 1.5;
    if (body === "sun" || body === "mercury" || body === "venus" || body === "mars") return 3;
    return 2;
  }
  function transitStepMs(body) {
    if (body === "moon") return HOUR_MS;
    if (body === "sun" || body === "mercury" || body === "venus" || body === "mars") return 3 * HOUR_MS;
    return 6 * HOUR_MS;
  }
  function goldenSectionMinimize(fn, left, right) {
    const ratio = (Math.sqrt(5) - 1) / 2;
    let a = left;
    let b = right;
    let c = b - ratio * (b - a);
    let d = a + ratio * (b - a);
    let fc = fn(c);
    let fd = fn(d);
    for (let i = 0; i < 40 && b - a > 1e3; i++) {
      if (fc < fd) {
        b = d;
        d = c;
        fd = fc;
        c = b - ratio * (b - a);
        fc = fn(c);
      } else {
        a = c;
        c = d;
        fc = fd;
        d = a + ratio * (b - a);
        fd = fn(d);
      }
    }
    const mid = (a + b) / 2;
    return { tMs: mid, value: fn(mid) };
  }
  function aspectOrbDistance(transitLon, natalLon, ideal) {
    const diff = ((transitLon - natalLon) % 360 + 360) % 360;
    const candidates = ideal === 0 || ideal === 180 ? [ideal] : [ideal, 360 - ideal];
    let best = 180;
    for (const target of candidates) {
      let delta = Math.abs(diff - target) % 360;
      if (delta > 180) delta = 360 - delta;
      if (delta < best) best = delta;
    }
    return best;
  }
  function computeTransitFacts(natalLongitudes, profile, at) {
    const bounds = startOfNaturalWeekLocal(profile.timezone, at);
    const targets = Object.keys(natalLongitudes).filter(
      (body) => natalLongitudes[body] !== void 0
    );
    if (targets.length === 0) return [];
    const transitLonCache = /* @__PURE__ */ new Map();
    const transitLongitudeAt = (body, tMs) => {
      const key = `${body}:${Math.round(tMs)}`;
      const hit = transitLonCache.get(key);
      if (hit !== void 0) return hit;
      const pos = getEphemeris().position(EPHEMERIS_BODY[body], jdUtOf(tMs));
      if (!pos) throw new Error("\u661F\u5386\u672A\u80FD\u8FD4\u56DE\u884C\u8FD0\u4F4D\u7F6E");
      const lon = (pos.longitude % 360 + 360) % 360;
      transitLonCache.set(key, lon);
      return lon;
    };
    const transits = [];
    const aspectTypes = Object.keys(ASPECT_IDEAL);
    for (const transitingBody of BODY_ORDER) {
      const orbLimit = transitOrbLimit(transitingBody);
      const stepMs = transitStepMs(transitingBody);
      for (const natalTarget of targets) {
        const natalLongitude = natalLongitudes[natalTarget];
        for (const aspectType of aspectTypes) {
          const ideal = ASPECT_IDEAL[aspectType];
          const orbAt = (tMs) => aspectOrbDistance(transitLongitudeAt(transitingBody, tMs), natalLongitude, ideal);
          const grid = [];
          for (let t = bounds.startMs; t <= bounds.endMs; t += stepMs) grid.push(t);
          if (grid[grid.length - 1] !== bounds.endMs) grid.push(bounds.endMs);
          const orbGrid = grid.map(orbAt);
          const candidates = [];
          for (let i = 0; i < grid.length; i++) {
            const prevOrb = i > 0 ? orbGrid[i - 1] : Infinity;
            const nextOrb = i < grid.length - 1 ? orbGrid[i + 1] : Infinity;
            if (orbGrid[i] <= orbLimit + 0.2 && orbGrid[i] <= prevOrb && orbGrid[i] <= nextOrb) {
              const lo = i > 0 ? grid[i - 1] : bounds.startMs;
              const hi = i < grid.length - 1 ? grid[i + 1] : bounds.endMs;
              const refined = goldenSectionMinimize(orbAt, lo, hi);
              candidates.push({ peakMs: refined.tMs, minOrb: refined.value });
            }
          }
          const mergedPeaks = [];
          for (const candidate of candidates.sort((a, b) => a.peakMs - b.peakMs)) {
            const last = mergedPeaks[mergedPeaks.length - 1];
            if (last && candidate.peakMs - last.peakMs < 6 * HOUR_MS) {
              if (candidate.minOrb < last.minOrb) {
                last.peakMs = candidate.peakMs;
                last.minOrb = candidate.minOrb;
              }
              continue;
            }
            mergedPeaks.push({ ...candidate });
          }
          const validPeaks = mergedPeaks.filter((p) => p.minOrb <= orbLimit);
          for (const peak of validPeaks) {
            const findCrossing = (dir) => {
              const boundLimit = dir < 0 ? bounds.startMs : bounds.endMs;
              if (orbAt(boundLimit) <= orbLimit) return boundLimit;
              let inside = peak.peakMs;
              let outsidePoint = boundLimit;
              for (let step = 0.5; step <= 48; step += 0.5) {
                const probe = peak.peakMs + dir * step * HOUR_MS;
                if (probe <= bounds.startMs || probe >= bounds.endMs) {
                  outsidePoint = Math.min(bounds.endMs, Math.max(bounds.startMs, probe));
                  break;
                }
                outsidePoint = probe;
                if (orbAt(probe) > orbLimit) break;
              }
              let lo = Math.min(inside, outsidePoint);
              let hi = Math.max(inside, outsidePoint);
              for (let k = 0; k < 20; k++) {
                const mid = (lo + hi) / 2;
                if (orbAt(mid) <= orbLimit) {
                  if (dir < 0) lo = mid;
                  else hi = mid;
                } else {
                  if (dir < 0) hi = mid;
                  else lo = mid;
                }
              }
              return dir < 0 ? hi : lo;
            };
            const rawStart = findCrossing(-1);
            const rawEnd = findCrossing(1);
            let startMs = Math.max(bounds.startMs, Math.round(rawStart / MINUTE_MS) * MINUTE_MS);
            let endMs = Math.min(bounds.endMs, Math.round(rawEnd / MINUTE_MS) * MINUTE_MS);
            if (startMs >= bounds.endMs || endMs <= bounds.startMs) continue;
            if (endMs <= startMs) {
              startMs = Math.max(bounds.startMs, endMs - MINUTE_MS);
              endMs = Math.min(bounds.endMs, startMs + MINUTE_MS);
            }
            const peakRoundedMs = Math.round(Math.min(endMs, Math.max(startMs, peak.peakMs)));
            const minOrbRounded = Math.round(peak.minOrb * 100) / 100;
            transits.push({
              startsAt: new Date(startMs).toISOString(),
              endsAt: new Date(endMs).toISOString(),
              transitingBody,
              natalTarget,
              aspect: aspectType,
              theme: `${TRANSIT_THEME[transitingBody]}\xB7${ASPECT_TONE[aspectType]}`,
              minOrb: minOrbRounded,
              peakAt: new Date(peakRoundedMs).toISOString(),
              exact: minOrbRounded <= 0.05,
              phase: at.getTime() < peak.peakMs ? "applying" : "separating"
            });
          }
        }
      }
    }
    const bestByKey = /* @__PURE__ */ new Map();
    for (const t of transits) {
      const key = `${t.transitingBody}:${t.aspect}:${t.natalTarget}`;
      const prev = bestByKey.get(key);
      if (!prev || t.minOrb < prev.minOrb || t.minOrb === prev.minOrb && t.peakAt < prev.peakAt) {
        bestByKey.set(key, t);
      }
    }
    return [...bestByKey.values()].sort((a, b) => {
      if (a.minOrb !== b.minOrb) return a.minOrb - b.minOrb;
      if (a.startsAt !== b.startsAt) return a.startsAt < b.startsAt ? -1 : 1;
      return a.transitingBody < b.transitingBody ? -1 : a.transitingBody > b.transitingBody ? 1 : 0;
    });
  }
  function transitTargetsOf(planets, longitudes) {
    const targets = {};
    for (const planet of planets) {
      if (planet.stability === "stable" && planet.sign !== null) {
        targets[planet.body] = longitudes[planet.body];
      }
    }
    return targets;
  }
  function buildApproximateFacts(profile, sampled, calculatedAt, transits) {
    const withHouses = sampled.anglesStable && sampled.houses.length === 12;
    const signOnlyCount = sampled.planets.filter((p) => p.stability === "signOnly").length;
    const unstableCount = sampled.planets.filter((p) => p.stability === "unstable").length;
    const noteParts = [];
    if (!withHouses) noteParts.push("\u7EA6\u65F6\uFF1A\u4E0A\u5347\u3001\u5929\u9876\u4E0E\u5BAB\u4F4D\u5728\u6240\u9009\u65F6\u6BB5\u5185\u4E0D\u7A33\u5B9A\uFF0C\u5DF2\u6309\u65E0\u5BAB\u4F4D\u8303\u56F4\u5C55\u793A");
    if (signOnlyCount > 0) noteParts.push("\u90E8\u5206\u661F\u4F53\u5EA6\u6570\u4E0D\u7A33\u5B9A\uFF0C\u4EC5\u5C55\u793A\u661F\u5EA7");
    if (unstableCount > 0) noteParts.push("\u4E2A\u522B\u661F\u4F53\u5728\u65F6\u6BB5\u5185\u8DE8\u661F\u5EA7\uFF0C\u5DF2\u9690\u85CF");
    return assembleFacts(profile, calculatedAt, transits, {
      houseSystem: sampled.houseSystem,
      dataCompleteness: withHouses ? "with-houses" : "without-houses",
      planets: sampled.planets,
      extraPoints: sampled.extraPoints,
      angles: sampled.angles,
      houses: sampled.houses,
      aspects: sampled.aspects,
      factStability: {
        angles: sampled.anglesStable ? { displayable: true, reason: null, detail: null } : hiddenStatus("unstable-in-range", "\u4E0A\u5347\u4E0E\u5929\u9876\u5728\u6240\u9009\u65F6\u6BB5\u5185\u4E0D\u7A33\u5B9A\uFF08\u6587\u6863 \xA79.2\uFF09"),
        houses: withHouses ? { displayable: true, reason: null, detail: null } : hiddenStatus("unstable-in-range", "\u4E0A\u5347\u4E0D\u7A33\u5B9A\uFF0C\u5BAB\u4F4D\u65E0\u6CD5\u786E\u5B9A\uFF0C\u5DF2\u6309\u65E0\u5BAB\u4F4D\u8303\u56F4\u964D\u7EA7\uFF08\u6587\u6863 \xA76.2\uFF09"),
        placements: Object.fromEntries(
          sampled.planets.map((p) => [
            p.body,
            p.stability === "stable" ? { displayable: true, reason: null, detail: null } : p.stability === "signOnly" ? { displayable: true, reason: null, detail: "\u8BE5\u661F\u4F53\u5728\u6240\u9009\u65F6\u6BB5\u5185\u5EA6\u6570\u4E0D\u7A33\u5B9A\uFF0C\u4EC5\u5C55\u793A\u661F\u5EA7" } : hiddenStatus("unstable-in-range", "\u8BE5\u661F\u4F53\u5728\u6240\u9009\u65F6\u6BB5\u5185\u661F\u5EA7\u4E0D\u7A33\u5B9A\uFF0C\u5DF2\u9690\u85CF")
          ])
        ),
        aspects: {
          displayable: true,
          reason: null,
          detail: `\u533A\u95F4\u5185\u6210\u76F8\u4E14\u7A33\u5B9A\u7684\u76F8\u4F4D\u5171 ${sampled.stableAspectCount} \u6761`
        },
        note: noteParts.length > 0 ? noteParts.join("\uFF1B") : null
      }
    });
  }
  function buildUnknownFacts(profile, interval, calculatedAt, transits) {
    const sampled = sampleFacts(profile, interval, {
      stepMinutes: UNKNOWN_SAMPLE_STEP_MINUTES,
      showDegrees: false,
      withAngles: false
    });
    const unknownExtras = Object.fromEntries(
      ["chiron", "northNode", "southNode"].map((key) => [
        key,
        { ...sampled.extraPoints[key], longitude: null, house: null, degreeInSign: null }
      ])
    );
    return assembleFacts(profile, calculatedAt, transits, {
      houseSystem: null,
      dataCompleteness: "without-houses",
      planets: sampled.planets.map((p) => ({ ...p, house: null })),
      extraPoints: unknownExtras,
      angles: { ascendant: hiddenAngle("ascendant"), midheaven: hiddenAngle("midheaven") },
      houses: [],
      aspects: sampled.aspects,
      factStability: {
        angles: hiddenStatus("time-unknown", "\u51FA\u751F\u65F6\u95F4\u672A\u77E5\uFF0C\u4E0D\u8BA1\u7B97\u4E0A\u5347\u4E0E\u5929\u9876\uFF08\u6587\u6863 \xA79.2\uFF09"),
        houses: hiddenStatus("time-unknown", "\u51FA\u751F\u65F6\u95F4\u672A\u77E5\uFF0C\u4E0D\u8BA1\u7B97\u5341\u4E8C\u5BAB\uFF08\u6587\u6863 \xA79.2\uFF09"),
        placements: Object.fromEntries(
          sampled.planets.map((p) => [
            p.body,
            // 展示口径就是「星座是否可用」：未知档一律不展示度数，星座稳定即展示
            // （快星体如月亮可能整日跨座而整颗隐藏；慢星体整日稳定，台账必须与展示一致）
            p.sign !== null ? {
              displayable: true,
              reason: null,
              detail: p.stability === "stable" ? "\u8BE5\u661F\u4F53\u661F\u5EA7\u4E0E\u6574\u5EA6\u6570\u5728\u5F53\u65E5\u7A33\u5B9A\uFF1B\u65F6\u95F4\u672A\u77E5\u6863\u4E0D\u5C55\u793A\u5EA6\u6570" : "\u8BE5\u661F\u4F53\u661F\u5EA7\u5728\u6574\u65E5\u5185\u7A33\u5B9A\uFF0C\u5EA6\u6570\u4E0D\u5C55\u793A"
            } : hiddenStatus("time-unknown", "\u8BE5\u661F\u4F53\u5728\u5F53\u65E5\u8DE8\u661F\u5EA7\uFF0C\u5F53\u524D\u8D44\u6599\u65E0\u6CD5\u786E\u5B9A")
          ])
        ),
        aspects: {
          displayable: true,
          reason: null,
          detail: `\u6574\u65E5\u5185\u6210\u76F8\u4E14\u7A33\u5B9A\u7684\u76F8\u4F4D\u5171 ${sampled.stableAspectCount} \u6761`
        },
        note: "\u51FA\u751F\u65F6\u95F4\u672A\u77E5\uFF1A\u672A\u8BA1\u7B97\u4E0A\u5347\u3001\u5929\u9876\u4E0E\u5BAB\u4F4D\uFF1B\u4EC5\u5C55\u793A\u6574\u65E5\u5185\u7A33\u5B9A\u7684\u661F\u4F53\u661F\u5EA7\u4E0E\u4E3B\u8981\u76F8\u4F4D"
      }
    });
  }
  function computeChartFactsAt(profile, at) {
    const calculatedAt = at.toISOString();
    switch (profile.timePrecision) {
      case "accurate": {
        const instant = resolveProfileInstant(profile);
        const snapshot = snapshotAt(instant.utcMs, profile.latitude, profile.longitude, true);
        const transitBounds = startOfNaturalWeekLocal(profile.timezone, at);
        const transits = computeTransitFacts(snapshot.longitudes, profile, at);
        return buildAccurateFacts(profile, snapshot, calculatedAt, transits);
      }
      case "approximate": {
        const interval = resolveProfileInterval(profile);
        const sampled = sampleFacts(profile, interval, {
          stepMinutes: APPROXIMATE_SAMPLE_STEP_MINUTES,
          showDegrees: true,
          withAngles: true
        });
        const representative = snapshotAt(interval.startMs, profile.latitude, profile.longitude, false);
        const transits = computeTransitFacts(
          transitTargetsOf(sampled.planets, representative.longitudes),
          profile,
          at
        );
        return buildApproximateFacts(profile, sampled, calculatedAt, transits);
      }
      case "unknown": {
        const interval = resolveProfileCivilDay(profile);
        return buildUnknownFacts(profile, interval, calculatedAt, []);
      }
    }
  }

  // apps/web/src/__tests__/golden/inputs.ts
  var REFERENCE_INSTANT = "2026-09-16T12:00:00.000Z";
  var REFERENCE_DATE = new Date(REFERENCE_INSTANT);
  var CITIES = {
    beijing: { name: "\u5317\u4EAC\u5E02\u5317\u4EAC\u57CE\u533A\u4E1C\u57CE\u533A", lat: 39.928341, lon: 116.41649, timezone: "Asia/Shanghai" },
    shanghai: { name: "\u4E0A\u6D77\u5E02\u4E0A\u6D77\u57CE\u533A\u5609\u5B9A\u533A", lat: 31.375869, lon: 121.265374, timezone: "Asia/Shanghai" },
    urumqi: { name: "\u65B0\u7586\u7EF4\u543E\u5C14\u81EA\u6CBB\u533A\u4E4C\u9C81\u6728\u9F50\u5E02\u5929\u5C71\u533A", lat: 43.794399, lon: 87.631676, timezone: "Asia/Shanghai" },
    hongkong: { name: "\u9999\u6E2F\u7279\u522B\u884C\u653F\u533A\u4E2D\u897F\u533A", lat: 22.281981, lon: 114.154373, timezone: "Asia/Hong_Kong" },
    chengdu: { name: "\u56DB\u5DDD\u7701\u6210\u90FD\u5E02\u53CC\u6D41\u533A", lat: 30.574449, lon: 103.923566, timezone: "Asia/Shanghai" }
  };
  function baziInput(patch) {
    return { name: "\u6837\u4F8B", gender: "male", ...patch };
  }
  var BAZI_CASES = [
    {
      id: "lichun-before",
      covers: "\u8282\u6C14\u4EA4\u63A5\uFF1A\u7ACB\u6625\u524D 2 \u5206\u949F\uFF0C\u4ECD\u5C5E\u4E0A\u4E00\u8282\u6C14",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 2e3, month: 2, day: 4 },
        birthTime: { hour: "20", minute: "38" },
        location: CITIES.beijing
      })
    },
    {
      id: "lichun-after",
      covers: "\u8282\u6C14\u4EA4\u63A5\uFF1A\u7ACB\u6625\u540E 5 \u5206\u949F\uFF0C\u5E74\u67F1\u6708\u67F1\u8DE8\u8282\u6C14\u5207\u6362",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 2e3, month: 2, day: 4 },
        birthTime: { hour: "20", minute: "45" },
        location: CITIES.beijing
      })
    },
    {
      id: "zi-late",
      covers: "\u5B50\u65F6\u524D\u540E\uFF1A\u665A\u5B50\u65F6 23:30\uFF081995 \u5E74\u4E2D\u56FD\u5DF2\u505C\u7528\u590F\u4EE4\u65F6\uFF0C\u4E0D\u4F1A\u88AB\u6263\u51CF\u79FB\u51FA\u5B50\u65F6\uFF09",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 15 },
        birthTime: { hour: "23", minute: "30" },
        location: CITIES.beijing
      })
    },
    {
      id: "zi-early",
      covers: "\u5B50\u65F6\u524D\u540E\uFF1A\u65E9\u5B50\u65F6 00:30\uFF08\u4E0E zi-late \u76F8\u90BB\u7684\u4E0B\u4E00\u4E2A\u6C11\u7528\u65E5\uFF09",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 16 },
        birthTime: { hour: "00", minute: "30" },
        location: CITIES.beijing
      })
    },
    {
      id: "dst-1988-auto",
      covers: "\u4E2D\u56FD 1986\u20131991 \u5E74\u590F\u4EE4\u65F6\uFF1A\u9ED8\u8BA4\u6309\u590F\u4EE4\u65F6\u6263\u51CF 60 \u5206\u949F",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1988, month: 7, day: 15 },
        birthTime: { hour: "10", minute: "00" },
        location: CITIES.beijing
      })
    },
    {
      id: "dst-1988-standard",
      covers: "\u4E2D\u56FD 1986\u20131991 \u5E74\u590F\u4EE4\u65F6\uFF1AisStandardTime=true \u5173\u95ED\u6263\u51CF",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1988, month: 7, day: 15 },
        birthTime: { hour: "10", minute: "00", isStandardTime: true },
        location: CITIES.beijing
      })
    },
    {
      id: "leap-month",
      covers: "\u95F0\u6708\uFF1A\u519C\u5386 2023 \u5E74\u95F0\u4E8C\u6708\u521D\u5341",
      input: baziInput({
        calendarType: "lunar",
        birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.shanghai
      })
    },
    {
      id: "true-solar-on",
      covers: "\u771F\u592A\u9633\u65F6\u5F00\u5173\uFF1A\u5F00\uFF08\u4E4C\u9C81\u6728\u9F50\uFF0C\u7ECF\u5EA6\u5DEE\u7EA6 32\xB0\uFF0C1995 \u5E74\u65E0\u590F\u4EE4\u65F6\u5E72\u6270\uFF09",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 15 },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.urumqi
      })
    },
    {
      id: "true-solar-off",
      covers: "\u771F\u592A\u9633\u65F6\u5F00\u5173\uFF1A\u5173\uFF08\u65E0\u7ECF\u5EA6\uFF0C\u4E0D\u505A\u771F\u592A\u9633\u65F6\u4FEE\u6B63\uFF1B\u4E0E true-solar-on \u4EC5\u7ECF\u5EA6\u4E0D\u540C\uFF09",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 15 },
        birthTime: { hour: "12", minute: "00" },
        location: { name: "\u672A\u9009\u62E9\u57CE\u5E02", lat: null, lon: null }
      })
    },
    {
      id: "shanghai-1990",
      covers: "\u65F6\u533A\u5BF9\u7167\uFF1A\u4E0A\u6D77 1990-05-15 \u5904\u4E8E\u4E2D\u56FD\u590F\u4EE4\u65F6\uFF08\u4E0E hongkong \u540C\u4E00\u5899\u4E0A\u65F6\u523B\u3001\u540C\u4E00\u7ECF\u5EA6\u9644\u8FD1\uFF09",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1990, month: 5, day: 15 },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.shanghai
      })
    },
    {
      id: "hongkong",
      covers: "\u6E2F\u6FB3\u53F0\u65F6\u533A\uFF1AAsia/Hong_Kong\uFF0C1990 \u5E74\u9999\u6E2F\u65E0\u590F\u4EE4\u65F6\uFF08\u4E0E shanghai-1990 \u5BF9\u7167\uFF09",
      input: baziInput({
        calendarType: "solar",
        birthDate: { year: 1990, month: 5, day: 15 },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.hongkong
      })
    }
  ];
  var ZIWEI_CASES = [
    {
      id: "zi-late",
      covers: "\u5B50\u65F6\u524D\u540E\uFF1A\u665A\u5B50\u65F6 23:30\uFF08iztro timeIndex 12\uFF0C\u519C\u5386\u65E5\u987B\u52A0\u4E00\u5929\uFF1B1995 \u5E74\u65E0\u590F\u4EE4\u65F6\uFF09",
      input: {
        name: "\u6837\u4F8B",
        gender: "male",
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 15 },
        birthTime: { hour: "23", minute: "30" },
        location: CITIES.beijing
      }
    },
    {
      id: "zi-early",
      covers: "\u5B50\u65F6\u524D\u540E\uFF1A\u65E9\u5B50\u65F6 00:30\uFF08iztro timeIndex 0\uFF09",
      input: {
        name: "\u6837\u4F8B",
        gender: "male",
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 16 },
        birthTime: { hour: "00", minute: "30" },
        location: CITIES.beijing
      }
    },
    {
      id: "leap-month",
      covers: "\u95F0\u6708\uFF1A\u519C\u5386 2023 \u5E74\u95F0\u4E8C\u6708\u521D\u5341\uFF08\u6708\u4E2D\u5206\u754C fixLeap\uFF09",
      input: {
        name: "\u6837\u4F8B",
        gender: "female",
        calendarType: "lunar",
        birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.shanghai
      }
    },
    {
      id: "dst-1988",
      covers: "\u4E2D\u56FD 1986\u20131991 \u5E74\u590F\u4EE4\u65F6\uFF1A1988-07-15 \u9ED8\u8BA4\u6263\u51CF 60 \u5206\u949F",
      input: {
        name: "\u6837\u4F8B",
        gender: "female",
        calendarType: "solar",
        birthDate: { year: 1988, month: 7, day: 15 },
        birthTime: { hour: "10", minute: "00" },
        location: CITIES.beijing
      }
    },
    {
      id: "true-solar-urumqi",
      covers: "\u771F\u592A\u9633\u65F6\uFF1A\u4E4C\u9C81\u6728\u9F50\u7ECF\u5EA6\u4FEE\u6B63\u540E\u8DE8\u65F6\u8FB0\u8FB9\u754C\uFF081995 \u5E74\u65E0\u590F\u4EE4\u65F6\u5E72\u6270\uFF09",
      input: {
        name: "\u6837\u4F8B",
        gender: "male",
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 15 },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.urumqi
      }
    }
  ];
  var QIMEN_CASES = [
    {
      id: "dst-1988-chaibu",
      covers: "\u4E2D\u56FD 1986\u20131991 \u5E74\u590F\u4EE4\u65F6\uFF1A\u9ED8\u8BA4\u6263\u51CF\uFF0C\u62C6\u8865\u6CD5\u5B9A\u5C40",
      input: {
        datetime: "1988-07-15 10:00",
        longitude: CITIES.beijing.lon,
        timezone: CITIES.beijing.timezone,
        juMethod: "chaibu",
        category: "career",
        outputLength: "detailed"
      }
    },
    {
      id: "dst-1988-standard",
      covers: "\u4E2D\u56FD 1986\u20131991 \u5E74\u590F\u4EE4\u65F6\uFF1AisStandardTime=true \u5173\u95ED\u6263\u51CF",
      input: {
        datetime: "1988-07-15 10:00",
        longitude: CITIES.beijing.lon,
        timezone: CITIES.beijing.timezone,
        isStandardTime: true,
        juMethod: "chaibu",
        category: "career",
        outputLength: "detailed"
      }
    },
    {
      id: "zi-late-chaibu",
      covers: "\u5B50\u65F6\u524D\u540E\uFF1A\u665A\u5B50\u65F6 23:30 \u62C6\u8865\u6CD5\uFF08\u4E0A\u6D77\u7ECF\u5EA6\u4FEE\u6B63\u540E\u4ECD\u5728 23 \u65F6\u4EE5\u540E\uFF1B\u5B50\u521D 23:00 \u6362\u65E5\uFF09",
      input: {
        datetime: "1995-05-15 23:30",
        longitude: CITIES.shanghai.lon,
        timezone: CITIES.shanghai.timezone,
        juMethod: "chaibu",
        category: "wealth",
        outputLength: "detailed"
      }
    },
    {
      id: "lichun-after-zhirun",
      covers: "\u8282\u6C14\u4EA4\u63A5\uFF1A\u7ACB\u6625\u540E 5 \u5206\u949F\uFF0C\u7F6E\u95F0\u6CD5\uFF08\u8D85\u795E\u63A5\u6C14\u4E0E\u95F0\u5947\uFF09",
      input: {
        datetime: "2000-02-04 20:45",
        longitude: CITIES.chengdu.lon,
        timezone: CITIES.chengdu.timezone,
        juMethod: "zhirun",
        category: "decision",
        outputLength: "detailed"
      }
    },
    {
      id: "lichun-after-maoshan",
      covers: "\u8282\u6C14\u4EA4\u63A5\uFF1A\u7ACB\u6625\u540E 5 \u5206\u949F\uFF0C\u8305\u5C71\u6CD5\uFF08\u6309\u4EA4\u8282\u7CBE\u786E\u65F6\u5DEE\u5206\u4E09\u5143\uFF09",
      input: {
        datetime: "2000-02-04 20:45",
        longitude: CITIES.chengdu.lon,
        timezone: CITIES.chengdu.timezone,
        juMethod: "maoshan",
        category: "decision",
        outputLength: "detailed"
      }
    },
    {
      id: "urumqi-chaibu",
      covers: "\u771F\u592A\u9633\u65F6\uFF1A\u4E4C\u9C81\u6728\u9F50\u7ECF\u5EA6\u4FEE\u6B63\uFF08\u7EA6 2 \u5C0F\u65F6\uFF09\uFF0C\u62C6\u8865\u6CD5",
      input: {
        datetime: "1995-05-15 12:00",
        longitude: CITIES.urumqi.lon,
        timezone: CITIES.urumqi.timezone,
        juMethod: "chaibu",
        category: "love",
        outputLength: "brief"
      }
    }
  ];
  function astroProfile(patch) {
    return {
      name: null,
      birthTime: null,
      timeRange: null,
      timePrecision: "accurate",
      city: CITIES.shanghai.name,
      latitude: CITIES.shanghai.lat,
      longitude: CITIES.shanghai.lon,
      timezone: CITIES.shanghai.timezone,
      utcOffsetMinutes: 480,
      localTimeDisambiguation: null,
      tzdbVersion: "golden-fixed",
      ...patch
    };
  }
  var ASTROLOGY_CASES = [
    {
      id: "accurate-shanghai",
      covers: "\u7CBE\u786E\u6863\uFF1A1995-10-08 14:30 \u4E0A\u6D77\uFF08\u542B\u5BAB\u4F4D\u4E0E\u884C\u8FD0\uFF09",
      input: astroProfile({
        birthDate: { year: 1995, month: 10, day: 8 },
        birthTime: { hour: 14, minute: 30 }
      })
    },
    {
      id: "approximate-shanghai",
      covers: "\u7EA6\u65F6\u6863\uFF1A1995-10-08 [13:00, 16:00) \u4E0A\u6D77\uFF08\u533A\u95F4\u91C7\u6837\u7A33\u5B9A\u6027\uFF09",
      input: astroProfile({
        birthDate: { year: 1995, month: 10, day: 8 },
        timePrecision: "approximate",
        timeRange: {
          localStart: "1995-10-08T13:00:00+08:00",
          localEnd: "1995-10-08T16:00:00+08:00",
          timezone: "Asia/Shanghai"
        }
      })
    },
    {
      id: "unknown-shanghai",
      covers: "\u672A\u77E5\u65F6\u8FB0\u6863\uFF1A1995-10-10 \u4E0A\u6D77\uFF08\u65E0\u4E0A\u5347/\u5BAB\u4F4D\uFF0C\u53EA\u4FDD\u7559\u6574\u65E5\u7A33\u5B9A\u9879\uFF09",
      input: astroProfile({
        birthDate: { year: 1995, month: 10, day: 10 },
        timePrecision: "unknown",
        utcOffsetMinutes: null
      })
    },
    {
      id: "dst-1988-shanghai",
      covers: "\u4E2D\u56FD 1986\u20131991 \u5E74\u590F\u4EE4\u65F6\uFF1A1988-07-15 10:00 \u4E0A\u6D77\u6309\u6C11\u7528\u65F6 540 \u5206\u949F\u6362\u7B97 UTC",
      input: astroProfile({
        birthDate: { year: 1988, month: 7, day: 15 },
        birthTime: { hour: 10, minute: 0 },
        utcOffsetMinutes: 540
      })
    },
    {
      id: "accurate-hongkong",
      covers: "\u6E2F\u6FB3\u53F0\u65F6\u533A\uFF1A1990-05-15 12:00 \u9999\u6E2F",
      input: astroProfile({
        birthDate: { year: 1990, month: 5, day: 15 },
        birthTime: { hour: 12, minute: 0 },
        city: CITIES.hongkong.name,
        latitude: CITIES.hongkong.lat,
        longitude: CITIES.hongkong.lon,
        timezone: CITIES.hongkong.timezone
      })
    }
  ];
  function compatPerson(name, gender, patch) {
    return { name, gender, ...patch };
  }
  var COMPATIBILITY_CASES = [
    {
      id: "late-zi-x-dst",
      covers: "\u5B50\u65F6\u524D\u540E \xD7 \u4E2D\u56FD\u590F\u4EE4\u65F6\uFF1A\u4E00\u65B9\u665A\u5B50\u65F6\u3001\u4E00\u65B9 1988 \u5E74\u590F\u4EE4\u65F6",
      self: compatPerson("\u6211\u65B9", "male", {
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 15 },
        birthTime: { hour: "23", minute: "30" },
        location: CITIES.beijing
      }),
      partner: compatPerson("\u5BF9\u65B9", "female", {
        calendarType: "solar",
        birthDate: { year: 1988, month: 7, day: 15 },
        birthTime: { hour: "10", minute: "00" },
        location: CITIES.shanghai
      })
    },
    {
      id: "leap-x-true-solar",
      covers: "\u95F0\u6708 \xD7 \u771F\u592A\u9633\u65F6\uFF1A\u4E00\u65B9\u519C\u5386\u95F0\u6708\u3001\u4E00\u65B9\u4E4C\u9C81\u6728\u9F50\u7ECF\u5EA6\u4FEE\u6B63",
      self: compatPerson("\u6211\u65B9", "female", {
        calendarType: "lunar",
        birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.shanghai
      }),
      partner: compatPerson("\u5BF9\u65B9", "male", {
        calendarType: "solar",
        birthDate: { year: 1995, month: 5, day: 15 },
        birthTime: { hour: "12", minute: "00" },
        location: CITIES.urumqi
      })
    }
  ];

  // apps/web/src/__tests__/golden/projection.ts
  function roundTo(value, digits) {
    const factor = 10 ** digits;
    const rounded = Math.round(value * factor) / factor;
    return rounded === 0 ? 0 : rounded;
  }
  var round2 = (v) => roundTo(v, 2);
  var round42 = (v) => roundTo(v, 4);
  function projectAstrologyFacts(facts) {
    return {
      zodiacSystem: facts.zodiacSystem,
      houseSystem: facts.houseSystem,
      dataCompleteness: facts.dataCompleteness,
      calculatedAt: facts.calculatedAt,
      engineVersion: facts.engineVersion,
      orbTableVersion: facts.orbTableVersion,
      calculationRevision: facts.calculationRevision,
      planets: facts.planets.map((p) => ({
        body: p.body,
        sign: p.sign,
        degree: p.degree === null ? null : round42(p.degree),
        house: p.house,
        retrograde: p.retrograde,
        stability: p.stability
      })),
      extraPoints: facts.extraPoints ? {
        chiron: projectPoint(facts.extraPoints.chiron),
        northNode: projectPoint(facts.extraPoints.northNode),
        southNode: projectPoint(facts.extraPoints.southNode)
      } : null,
      angles: {
        ascendant: projectAngle(facts.angles.ascendant),
        midheaven: projectAngle(facts.angles.midheaven)
      },
      houses: facts.houses.map((h) => ({
        number: h.number,
        sign: h.sign,
        cuspDegree: round42(h.cuspDegree),
        stability: h.stability
      })),
      aspects: facts.aspects.map((a) => ({
        source: a.source,
        target: a.target,
        type: a.type,
        orb: a.orb === null ? null : round42(a.orb),
        strength: a.strength === null ? null : round42(a.strength),
        stability: a.stability
      })),
      transits: facts.transits.map((t) => ({
        startsAt: t.startsAt,
        endsAt: t.endsAt,
        transitingBody: t.transitingBody,
        natalTarget: t.natalTarget,
        aspect: t.aspect,
        theme: t.theme,
        minOrb: round2(t.minOrb),
        peakAt: t.peakAt,
        exact: t.exact,
        phase: t.phase
      })),
      factStability: {
        angles: { ...facts.factStability.angles },
        houses: { ...facts.factStability.houses },
        aspects: { ...facts.factStability.aspects },
        note: facts.factStability.note,
        placements: Object.fromEntries(
          Object.entries(facts.factStability.placements).map(([body, status]) => [body, { ...status }])
        )
      }
    };
  }
  function projectPoint(point) {
    return {
      point: point.point,
      label: point.label,
      sign: point.sign,
      degreeInSign: point.degreeInSign === null ? null : round42(point.degreeInSign),
      longitude: point.longitude === null ? null : round42(point.longitude),
      house: point.house,
      retrograde: point.retrograde,
      stability: point.stability
    };
  }
  function projectAngle(angle) {
    return {
      point: angle.point,
      sign: angle.sign,
      degree: angle.degree === null ? null : round42(angle.degree),
      longitude: angle.longitude === null ? null : round42(angle.longitude),
      stability: angle.stability
    };
  }
  function projectAstrologyReport(report) {
    return {
      headline: report.headline ? { text: report.headline.text, factReferences: [...report.headline.factReferences] } : null,
      bigThree: report.bigThree ? {
        sun: report.bigThree.sun ? { ...report.bigThree.sun } : null,
        moon: report.bigThree.moon ? { ...report.bigThree.moon } : null,
        ascendant: report.bigThree.ascendant ? { ...report.bigThree.ascendant } : null
      } : null,
      modules: report.modules.map((m) => {
        var _a;
        return {
          id: m.id,
          title: m.title,
          summary: m.summary,
          tags: [...m.tags],
          action: m.action,
          factReferences: [...m.factReferences],
          scenario: (_a = m.scenario) != null ? _a : null,
          weekly: m.weekly ? {
            weekRange: m.weekly.weekRange,
            transitNote: m.weekly.transitNote,
            opportunity: m.weekly.opportunity,
            caution: m.weekly.caution,
            action: m.weekly.action,
            factReferences: [...m.weekly.factReferences]
          } : null
        };
      }),
      transits: report.transits ? {
        weekRange: report.transits.weekRange,
        transitNote: report.transits.transitNote,
        opportunity: report.transits.opportunity,
        caution: report.transits.caution,
        action: report.transits.action,
        transitReferences: [...report.transits.transitReferences],
        keyAspects: report.transits.keyAspects.map((k) => ({
          refKey: k.refKey,
          energy: k.energy,
          life: k.life,
          practice: k.practice
        }))
      } : null
    };
  }

  // tooling/scripts/android-engine/entries/shared.ts
  var REFERENCE_INSTANT_ISO = REFERENCE_DATE.toISOString();
  function expose(module) {
    globalThis.__spike = module;
  }
  function exposeReal(module) {
    globalThis.__mingli = module;
  }
  function requireCase(cases, caseId) {
    const found = cases.find((c) => c.id === caseId);
    if (!found) {
      throw new Error(`\u672A\u77E5\u6837\u4F8B id\uFF1A${caseId}\uFF08\u53EF\u7528\uFF1A${cases.map((c) => c.id).join(", ")}\uFF09`);
    }
    return found;
  }
  var RealInputError = class extends Error {
    constructor(code, message) {
      super(message);
      __publicField(this, "code");
      this.code = code;
    }
  };
  function envelope(discipline, payload, startedAt) {
    return {
      ok: true,
      discipline,
      engineVersion: "0.1.0+6a06dc70c6b4",
      // 2：payload 带界面要显示的现算内容（校正后的出生时间等），历史回看不重算
      schemaVersion: 2,
      elapsedMs: Date.now() - startedAt,
      payload
    };
  }
  function failure(error) {
    var _a, _b;
    const err = error;
    return {
      ok: false,
      error: {
        code: (_a = err == null ? void 0 : err.code) != null ? _a : "ENGINE_EXCEPTION",
        message: (_b = err == null ? void 0 : err.message) != null ? _b : String(error)
      }
    };
  }
  function parseInput(inputJson) {
    var _a;
    try {
      return JSON.parse(inputJson);
    } catch (error) {
      throw new RealInputError("INVALID_INPUT", `\u8F93\u5165\u4E0D\u662F\u5408\u6CD5 JSON\uFF1A${(_a = error == null ? void 0 : error.message) != null ? _a : error}`);
    }
  }

  // tooling/scripts/android-engine/entries/astrology.ts
  expose({
    id: "astrology",
    caseIds: ASTROLOGY_CASES.map((c) => c.id),
    run(caseId) {
      const item = requireCase(ASTROLOGY_CASES, caseId);
      const facts = computeChartFactsAt(item.input, REFERENCE_DATE);
      const analysis = analyzeChartFacts(facts);
      const report = buildLocalAstrologyReport(facts, analysis, { at: REFERENCE_DATE });
      return {
        facts: projectAstrologyFacts(facts),
        report: projectAstrologyReport(report)
      };
    }
  });
  exposeReal({
    id: "astrology",
    chart(inputJson, referenceEpochMs) {
      var _a;
      const startedAt = Date.now();
      try {
        const form = parseInput(inputJson);
        const profile = mapFormToAstroProfile(form, { tzdbVersion: "android-intl" });
        if (!profile) throw new RealInputError("INVALID_INPUT", rejectReason(form));
        const at = new Date(referenceEpochMs);
        const facts = computeChartFactsAt(profile, at);
        const analysis = analyzeChartFacts(facts);
        const report = buildLocalAstrologyReport(facts, analysis, { topic: (_a = form.topic) != null ? _a : null, at });
        return envelope(
          "astrology",
          { profile, facts, analysis, report, ...readingCopy(facts, analysis) },
          startedAt
        );
      } catch (error) {
        return failure(error);
      }
    }
  });
  function rejectReason(form) {
    var _a;
    if (form.timePrecision === "accurate" && form.birthDate && ((_a = form.location) == null ? void 0 : _a.timezone)) {
      const wall = { ...form.birthDate, hour: Number(form.birthTime.hour), minute: Number(form.birthTime.minute) };
      if (resolveLocalWallTime(wall, form.location.timezone, { disambiguation: "first" }).nonexistent) {
        return "\u8BE5\u51FA\u751F\u65F6\u95F4\u56E0\u590F\u4EE4\u65F6\u62E8\u5FEB\u800C\u4E0D\u5B58\u5728\uFF0C\u8BF7\u6838\u5BF9\u6216\u6539\u9009\u5176\u4ED6\u65F6\u95F4";
      }
    }
    return "\u8BF7\u6838\u5BF9\u51FA\u751F\u65E5\u671F\u3001\u65F6\u95F4\u4E0E\u51FA\u751F\u5730";
  }
  function readingCopy(facts, analysis) {
    var _a;
    const copy = Object.fromEntries(
      facts.planets.filter((p) => p.sign && ["stable", "signOnly"].includes(p.stability)).map((p) => [
        p.body,
        { plain: planetPlainSentence(p.body, p.sign), house: planetHouseText(p.body, p.house) }
      ])
    );
    const notes = analysis.dignities.map((d) => [
      `${PLANET_CN[d.body]} \xB7 ${DIGNITY_LABEL[d.dignity]}`,
      dignityPlainNote(d.dignity, d.body, d.sign)
    ]);
    for (const ruler of (_a = analysis.houseRulers) != null ? _a : []) {
      if (ruler.house !== 7 && ruler.house !== 10 || !ruler.placementHouse) continue;
      const build = ruler.house === 7 ? buildSeventhRulerCopy : buildTenthRulerCopy;
      notes.push([`\u7B2C${ruler.house}\u5BAB\u4E3B\u661F \xB7 ${PLANET_CN[ruler.ruler]}`, build(ruler.ruler, ruler.placementHouse)]);
    }
    return {
      copy,
      notes: notes.map(([title, text]) => [title, typeof text === "string" ? text : text.text]),
      patterns: analysis.patterns.map((p) => describePattern(p, (body) => PLANET_CN[body]))
    };
  }
})();
