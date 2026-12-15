// Browser-side engine for the playground: parse the first method of oldV/newV (and the other methods of the class
// it may call), run it with Java int semantics,
// diff the two versions, and judge each change by running hybrids (old + just that change) on many inputs.
// Everything here is plain JS so the page works without a server; it tests, it does not prove.
(function (root) {
"use strict";

var TYPES = {int: "I", long: "I", short: "I", byte: "I", char: "I", double: "D", float: "D", boolean: "Z"};
var MAX_STEPS = 20000;

function Unsupported(msg) { this.message = msg; }

// a numeric literal: {v, isInt}; hex is an int (or long, kept as 32 bits)
function numLit(t) {
  if (/^0[xX]/.test(t)) return {v: parseInt(t.replace(/[lL]$/, "").slice(2), 16) | 0, isInt: true};
  var s = t.replace(/[lLdDfF]$/, "");
  if (/[.eE]/.test(s) || /[dDfF]$/.test(t)) return {v: parseFloat(s), isInt: false};
  return {v: parseInt(s, 10) | 0, isInt: true};
}

// ---------------------------------------------------------------- text helpers
function stripComments(src) {
  var out = "", i = 0, n = src.length;
  while (i < n) {
    if (src.startsWith("//", i)) { var j = src.indexOf("\n", i); j = j < 0 ? n : j; out += " ".repeat(j - i); i = j; }
    else if (src.startsWith("/*", i)) { var k = src.indexOf("*/", i + 2); k = k < 0 ? n : k + 2; out += src.slice(i, k).replace(/[^\n]/g, " "); i = k; }
    else if (src[i] === '"' || src[i] === "'") { var q = src[i], m = i + 1; while (m < n && src[m] !== q) m += src[m] === "\\" ? 2 : 1; out += src.slice(i, m + 1); i = m + 1; }
    else { out += src[i]; i++; }
  }
  return out;
}

function matchBrace(s, i) {
  for (var d = 0; i < s.length; i++) {
    if (s[i] === "{") d++;
    else if (s[i] === "}") { d--; if (d === 0) return i; }
  }
  throw new Unsupported("unbalanced braces");
}

// ---------------------------------------------------------------- tokens
var TOK = /\s*(?:(0[xX][0-9a-fA-F]+[lL]?|\d+\.\d*(?:[eE][-+]?\d+)?[dDfF]?|\.\d+(?:[eE][-+]?\d+)?[dDfF]?|\d+[eE][-+]?\d+[dDfF]?|\d+[lLdDfF]?)|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)|(>>>=|<<=|>>=|>>>|\+\+|--|&&|\|\||==|!=|<=|>=|\+=|-=|\*=|\/=|%=|<<|>>|[-+*\/%<>=!?:;,(){}\[\]&|^~])|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)+'))/y;

function tokenize(text, line0) {
  var out = [], pos = 0, line = line0;
  while (pos < text.length) {
    if (!text.slice(pos).trim()) break;
    TOK.lastIndex = pos;
    var m = TOK.exec(text);
    if (!m) throw new Unsupported("unexpected '" + text.slice(pos, pos + 12).trim() + "'");
    var kind = m[1] !== undefined ? "num" : m[2] !== undefined ? "id" : m[4] !== undefined ? "str" : "op";
    var tok = m[1] || m[2] || m[3] || m[4];
    var start = m.index + m[0].indexOf(tok);
    line += (text.slice(pos, start).match(/\n/g) || []).length;
    out.push({k: kind, t: tok, line: line});
    pos = TOK.lastIndex;
  }
  return out;
}

// ---------------------------------------------------------------- parser
function Parser(toks) { this.t = toks; this.i = 0; }
Parser.prototype = {
  peek: function (k) { return this.t[this.i + (k || 0)] || {k: null, t: null, line: null}; },
  at: function (t) { return this.peek().t === t; },
  take: function (t) {
    var x = this.peek();
    if (x.t === null || (t !== undefined && x.t !== t)) throw new Unsupported("expected '" + t + "' but found '" + x.t + "' (line " + x.line + ")");
    this.i++; return x;
  },
  takeAny: function (ts) { var x = this.peek(); if (ts.indexOf(x.t) < 0) throw new Unsupported("unexpected '" + x.t + "'"); this.i++; return x; },
  block: function () { var items = []; while (this.peek().t !== null && !this.at("}")) items.push(this.stmt()); return items; },
  stmt: function () {
    var x = this.peek(), t = x.t, line = x.line, s;
    if (t === "{") { this.take("{"); var body = this.block(); var end = this.take("}").line; return {k: "block", body: body, l0: line, l1: end}; }
    if (t === "if") {
      this.take("if"); this.take("("); var c = this.expr(); this.take(")");
      var th = this.stmt(), el = null;
      if (this.at("else")) { this.take("else"); el = this.stmt(); }
      return {k: "if", cond: c, then: th, els: el, l0: line, l1: (el || th).l1};
    }
    if (t === "for") {
      this.take("for"); this.take("(");
      var init = this.at(";") ? (this.take(";"), null) : this.simpleList([";"]);
      var cond = this.at(";") ? ["bool", true] : this.expr(); this.take(";");
      var upd = this.at(")") ? (this.take(")"), null) : this.simpleList([")"]);
      var b = this.stmt();
      return {k: "loop", init: init, cond: cond, upd: upd, body: b, l0: line, l1: b.l1};
    }
    if (t === "while") { this.take("while"); this.take("("); var wc = this.expr(); this.take(")"); var wb = this.stmt(); return {k: "loop", init: null, cond: wc, upd: null, body: wb, l0: line, l1: wb.l1}; }
    if (t === "do") { this.take("do"); var db = this.stmt(); this.take("while"); this.take("("); var dc = this.expr(); this.take(")"); var de = this.take(";").line; return {k: "loop", init: null, cond: dc, upd: null, body: db, isDo: true, l0: line, l1: de}; }
    if (t === "return") { this.take("return"); var e = this.at(";") ? null : this.expr(); var re = this.take(";").line; return {k: "return", e: e, l0: line, l1: re}; }
    if (t === "break" || t === "continue") { this.take(); var be = this.take(";").line; return {k: t, l0: line, l1: be}; }
    if (t === ";") { this.take(";"); return {k: "block", body: [], l0: line, l1: line}; }
    if (t === "switch" || t === "try" || t === "throw") throw new Unsupported("'" + t + "' is not supported");
    s = this.simple([";"]); s.l0 = line; return s;
  },
  simpleList: function (terms) {
    var line = this.peek().line, items = [this.simple([",", ";", ")"])];
    while (this.t[this.i - 1].t === ",") items.push(this.simple([",", ";", ")"]));
    if (terms.indexOf(this.t[this.i - 1].t) < 0) throw new Unsupported("bad for header");
    return items.length === 1 ? items[0] : {k: "block", body: items, l0: line, l1: items[items.length - 1].l1};
  },
  simple: function (terms) {
    var x = this.peek(), line = x.line;
    if (x.t === "final") { this.take(); x = this.peek(); }
    if (x.k === "id" && TYPES[x.t] && this.peek(1).t === "[" && this.peek(2).t === "]") {
      // local array: int[] a; int[] a = new int[4]; int[] a = {1, 2};
      var et = TYPES[this.take().t], avars = []; this.take("["); this.take("]");
      for (;;) {
        var an = this.take().t, ai = null;
        if (this.at("=")) {
          this.take("=");
          if (this.at("{")) { this.take("{"); var el = []; while (!this.at("}")) { el.push(this.expr()); if (this.at(",")) this.take(","); } this.take("}"); ai = ["arrlit", et, el]; }
          else ai = this.expr();
        }
        avars.push([an, ai]);
        if (this.at(",") && terms.indexOf(",") < 0) { this.take(","); continue; }
        break;
      }
      return {k: "decl", type: "A" + et, vars: avars, l0: line, l1: this.takeAny(terms).line};
    }
    if (x.k === "id" && TYPES[x.t] && this.peek(1).k === "id") {
      var ty = TYPES[this.take().t], vars = [];
      for (;;) {
        var name = this.take().t, init = null;
        if (this.at("=")) { this.take("="); init = this.expr(); }
        vars.push([name, init]);
        if (this.at(",") && terms.indexOf(",") < 0) { this.take(","); continue; }
        break;
      }
      var end = this.takeAny(terms).line;
      return {k: "decl", type: ty, vars: vars, l0: line, l1: end};
    }
    if (x.t === "++" || x.t === "--") {
      var op0 = this.take().t, nm = this.take().t, e0 = this.takeAny(terms).line;
      return {k: "assign", name: nm, e: ["bin", op0[0], ["var", nm], ["num", "1"]], l0: line, l1: e0};
    }
    if (x.k === "id" && this.peek(1).t === "(") {
      // a call as a statement, e.g. System.out.println(..) or helper(x);
      var ce = this.expr(); return {k: "expr", e: ce, l0: line, l1: this.takeAny(terms).line};
    }
    if (x.k === "id" && this.peek(1).t === "[") {
      var an2 = this.take().t; this.take("["); var idx = this.expr(); this.take("]");
      var aop = this.take().t, ae;
      if (aop === "++" || aop === "--") ae = ["bin", aop[0], ["aget", an2, idx], ["num", "1"]];
      else if (["=", "+=", "-=", "*=", "/=", "%="].indexOf(aop) >= 0) { ae = this.expr(); if (aop !== "=") ae = ["bin", aop[0], ["aget", an2, idx], ae]; }
      else throw new Unsupported("unsupported statement near '" + an2 + "[...] " + aop + "'");
      return {k: "astore", name: an2, idx: idx, e: ae, l0: line, l1: this.takeAny(terms).line};
    }
    if (x.k === "id") {
      var n2 = this.take().t, op = this.take().t, e;
      if (op === "++" || op === "--") e = ["bin", op[0], ["var", n2], ["num", "1"]];
      else if (["=", "+=", "-=", "*=", "/=", "%="].indexOf(op) >= 0) { e = this.expr(); if (op !== "=") e = ["bin", op[0], ["var", n2], e]; }
      else throw new Unsupported("unsupported statement near '" + n2 + " " + op + "'");
      var e1 = this.takeAny(terms).line;
      return {k: "assign", name: n2, e: e, l0: line, l1: e1};
    }
    throw new Unsupported("unsupported statement starting with '" + x.t + "' (line " + line + ")");
  },
  expr: function () {
    var c = this.binary(0);
    if (this.at("?")) { this.take("?"); var a = this.expr(); this.take(":"); var b = this.expr(); return ["ite", c, a, b]; }
    return c;
  },
  LV: [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>", ">>>"], ["+", "-"], ["*", "/", "%"]],
  binary: function (lv) {
    if (lv === this.LV.length) return this.unary();
    var left = this.binary(lv + 1);
    while (this.LV[lv].indexOf(this.peek().t) >= 0 && this.peek().k === "op") { var op = this.take().t; left = ["bin", op, left, this.binary(lv + 1)]; }
    return left;
  },
  unary: function () {
    var t = this.peek().t;
    if (t === "-" || t === "+" || t === "!" || t === "~") { this.take(); var e = this.unary(); return t === "-" ? ["neg", e] : t === "!" ? ["not", e] : t === "~" ? ["bnot", e] : e; }
    if ((t === "++" || t === "--") && this.peek(1).k === "id" && this.peek(2).t !== "[") { this.take(); return ["preinc", this.take().t, t[0]]; }
    if (t === "(" && TYPES[this.peek(1).t] && this.peek(2).t === ")") { this.take("("); var ty = TYPES[this.take().t]; this.take(")"); return ["cast", ty, this.unary()]; }
    var p = this.primary();
    if (this.at("++") || this.at("--")) {
      if (p[0] !== "var") throw new Unsupported("++/-- on an array element inside an expression is not supported");
      return ["postinc", p[1], this.take().t[0]];
    }
    return p;
  },
  primary: function () {
    var x = this.peek();
    if (x.t === "(") { this.take("("); var e = this.expr(); this.take(")"); return e; }
    if (x.k === "num") { this.take(); return ["num", x.t]; }
    if (x.k === "str") {
      this.take();
      if (x.t[0] === "'") { var ch = JSON.parse('"' + x.t.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"'); return ["num", String(ch.charCodeAt(0))]; }
      return ["str", x.t];
    }
    if (x.t === "true" || x.t === "false") { this.take(); return ["bool", x.t === "true"]; }
    if (x.t === "new" && TYPES[this.peek(1).t] && this.peek(2).t === "[") {
      this.take(); var nt = TYPES[this.take().t]; this.take("["); var size = this.expr(); this.take("]"); return ["newarr", nt, size];
    }
    if (x.k === "id" && this.peek(1).t === "=") { this.take(); this.take("="); return ["assignx", x.t, this.expr()]; }
    if (x.k === "id" && this.peek(1).t === "[") { this.take(); this.take("["); var ix = this.expr(); this.take("]"); return ["aget", x.t, ix]; }
    if (x.k === "id") {
      this.take();
      if (this.at("(")) {
        this.take("("); var args = [];
        while (!this.at(")")) { args.push(this.expr()); if (this.at(",")) this.take(","); }
        this.take(")"); return ["call", x.t, args];
      }
      return ["var", x.t];
    }
    throw new Unsupported("unexpected '" + x.t + "' (line " + x.line + ")");
  }
};

// the first method of the class is the one compared: header, parameters, statements with 1-based line numbers
// of the whole file. The class's other methods come along in .methods ("name/arity" -> method) for calls.
function parseMethod(src) {
  var clean = stripComments(src);
  var re = /(?:public|private|protected|static|final|\s)*\b(int|long|short|byte|char|double|float|boolean|void)\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*(?:throws[^{]*)?\{/g;
  var all = [], methods = {}, m;
  while ((m = re.exec(clean))) {
    var open = m.index + m[0].length - 1, close = matchBrace(clean, open);
    var params = [];
    m[3].split(",").map(function (p) { return p.trim(); }).filter(Boolean).forEach(function (p) {
      var mm = /^(?:final\s+)?([A-Za-z_$][\w$]*)\s+([A-Za-z_$][\w$]*)$/.exec(p);
      if (!mm || !TYPES[mm[1]]) throw new Unsupported("parameter '" + p + "' of " + m[2] + " is not a primitive");
      params.push({name: mm[2], type: TYPES[mm[1]], jtype: mm[1]});
    });
    var line0 = clean.slice(0, open + 1).split("\n").length;
    var p = new Parser(tokenize(clean.slice(open + 1, close), line0));
    var meth = {name: m[2], key: m[2] + "/" + params.length, ret: m[1], params: params, stmts: p.block(),
                lb: line0, le: clean.slice(0, close + 1).split("\n").length};
    all.push(meth); methods[meth.key] = meth;
    re.lastIndex = close + 1;      // methods inside a method body are not a thing; skip it
  }
  if (!all.length) throw new Unsupported("no method found (expected e.g. public static double snippet(int x) { ... })");
  all[0].methods = methods; all[0].all = all;
  return all[0];
}

// ---------------------------------------------------------------- interpreter (Java semantics for int/double)
function JavaError(name) { this.name = name; }
var MATHC = {"Math.PI": Math.PI, "Math.E": Math.E, "Integer.MAX_VALUE": 2147483647, "Integer.MIN_VALUE": -2147483648,
             "Double.MAX_VALUE": Number.MAX_VALUE, "Double.MIN_VALUE": Number.MIN_VALUE, "Double.POSITIVE_INFINITY": Infinity,
             "Double.NEGATIVE_INFINITY": -Infinity, "Double.NaN": NaN};
// Math.getExponent(double): the unbiased binary exponent
function getExponent(x) {
  if (!isFinite(x)) return 1024;
  if (x === 0) return -1023;
  var e = Math.floor(Math.log2(Math.abs(x)));
  if (Math.abs(x) / Math.pow(2, e) >= 2) e++; else if (Math.abs(x) / Math.pow(2, e) < 1) e--;
  return Math.max(e, -1023);
}
function Ret(v) { this.v = v; }
function Brk() {}
function Cont() {}

function toInt(v) { return Math.trunc(v) | 0; }

function run(method, inputs, opts) {
  opts = opts || {};
  var env = {}, types = {}, trace = [], steps = 0, depth = 0, methods = method.methods || {};
  // with opts.trace: every value a line writes and every condition it decides, as [line, variable or null, value]
  var notes = [], cur = 0;
  function note(name, v) { if (opts.trace && cur) notes.push([cur, name, v]); }
  method.params.forEach(function (p) { env[p.name] = p.type === "I" ? (inputs[p.name] | 0) : p.type === "Z" ? !!inputs[p.name] : +inputs[p.name]; types[p.name] = p.type; });
  function conv(v, t) { return t === "I" ? (typeof v === "number" && !Number.isInteger(v) ? toInt(v) : v | 0) : t === "D" ? +v : t === "Z" ? !!v : v; }
  // a call to another method of the class: fresh locals, Java argument and return conversions
  function invoke(callee, args) {
    if (++depth > 200) throw new JavaError("StackOverflowError");
    var se = env, st = types, sl = cur;
    env = {}; types = {};
    callee.params.forEach(function (p, i) { env[p.name] = conv(args[i], p.type); types[p.name] = p.type; });
    try { callee.stmts.forEach(exec); return undefined; }
    catch (x) { if (x instanceof Ret) return callee.ret === "void" ? undefined : conv(x.v, TYPES[callee.ret]); throw x; }
    finally { env = se; types = st; cur = sl; depth--; }
  }
  function arr(name) {
    var a = env[name];
    if (!Array.isArray(a)) { if (a === null) throw new JavaError("NullPointerException"); throw new Unsupported("'" + name + "' is not an array"); }
    return a;
  }
  function index(a, i) { if (i < 0 || i >= a.length) throw new JavaError("ArrayIndexOutOfBoundsException"); return i; }
  function tick(line) { if (++steps > MAX_STEPS) throw new JavaError("timeout"); if (line) cur = line; if (opts.trace && line) trace.push(line); }
  function typeOf(e) {
    switch (e[0]) {
      case "num": return numLit(e[1]).isInt ? "I" : "D";
      case "preinc": case "postinc": return types[e[1]] || "I";
      case "str": return "S";
      case "bool": case "not": return "Z";
      case "var": return types[e[1]] || "I";
      case "assignx": return types[e[1]] || "I";
      case "neg": case "bnot": return typeOf(e[1]);
      case "cast": return e[1];
      case "ite": var a = typeOf(e[2]), b = typeOf(e[3]); return a === "D" || b === "D" ? "D" : a;
      case "call":
        var cm = methods[e[1] + "/" + e[2].length];
        if (cm) return TYPES[cm.ret] || "I";
        return /^Math\.(min|max|abs)$/.test(e[1]) && e[2].every(function (x) { return typeOf(x) === "I"; }) ? "I" : "D";
      case "aget": return (types[e[1]] || "AI").slice(1);
      case "newarr": case "arrlit": return "A" + e[1];
      case "bin":
        if (["==", "!=", "<", ">", "<=", ">=", "&&", "||"].indexOf(e[1]) >= 0) return "Z";
        if (["<<", ">>", ">>>"].indexOf(e[1]) >= 0) return typeOf(e[2]);
        var l = typeOf(e[2]), r = typeOf(e[3]); return l === "D" || r === "D" ? "D" : l === "Z" ? "Z" : "I";
    }
    return "I";
  }
  function ev(e) {
    switch (e[0]) {
      case "num": return numLit(e[1]).v;
      case "bool": return e[1];
      case "var":
        if (e[1] in env) return env[e[1]];
        if (MATHC[e[1].replace(/^java\.lang\./, "")] !== undefined) return MATHC[e[1].replace(/^java\.lang\./, "")];
        throw new Unsupported("unknown variable '" + e[1] + "'");
      case "str": return e[1];
      case "preinc": case "postinc":
        var was = ev(["var", e[1]]); assign(e[1], ev(["bin", e[2], ["num", String(was)], ["num", "1"]]), types[e[1]]);
        return e[0] === "preinc" ? env[e[1]] : was;
      case "assignx": var v = ev(e[2]); assign(e[1], v, typeOf(e[2])); return env[e[1]];
      case "neg": var x = ev(e[1]); return typeOf(e[1]) === "I" ? (-x) | 0 : -x;
      case "not": return !ev(e[1]);
      case "bnot": return ~ev(e[1]);
      case "cast": var c = ev(e[2]); return e[1] === "I" ? (typeOf(e[2]) === "D" ? toInt(c) : c | 0) : e[1] === "D" ? +c : c;
      case "ite": return ev(e[1]) ? ev(e[2]) : ev(e[3]);
      case "aget": var ga = arr(e[1]); return ga[index(ga, ev(e[2]))];
      case "newarr":
        var n = ev(e[2]);
        if (n < 0) throw new JavaError("NegativeArraySizeException");
        if (n > 100000) throw new Unsupported("array too large");
        return new Array(n).fill(e[1] === "Z" ? false : 0);
      case "arrlit": return e[2].map(function (x) { return conv(ev(x), e[1]); });
      case "call":
        var args = e[2].map(ev), f = e[1].replace(/^java\.lang\./, "");
        if (methods[f + "/" + args.length]) return invoke(methods[f + "/" + args.length], args);
        if (/^System\.(out|err)\.print/.test(f)) return undefined;      // output is not part of the result
        if (f === "Math.getExponent") return getExponent(args[0]);
        if (f === "Math.min") return Math.min(args[0], args[1]);
        if (f === "Math.max") return Math.max(args[0], args[1]);
        if (f === "Math.abs") return typeOf(e[2][0]) === "I" ? Math.abs(args[0]) | 0 : Math.abs(args[0]);
        var g = f.replace(/^Math\./, "");
        if (f.indexOf("Math.") === 0 && typeof Math[g] === "function") return Math[g].apply(null, args);
        throw new Unsupported("call to " + e[1] + " is not supported");
      case "bin":
        var op = e[1];
        if (op === "&&") return !!(ev(e[2]) && ev(e[3]));
        if (op === "||") return !!(ev(e[2]) || ev(e[3]));
        var a = ev(e[2]), b = ev(e[3]), isInt = typeOf(e) === "I";
        switch (op) {
          case "+": return isInt ? (a + b) | 0 : a + b;
          case "-": return isInt ? (a - b) | 0 : a - b;
          case "*": return isInt ? Math.imul(a, b) : a * b;
          case "/": if (isInt) { if (b === 0) throw new JavaError("ArithmeticException"); return toInt(a / b); } return a / b;
          case "%": if (isInt && b === 0) throw new JavaError("ArithmeticException"); return isInt ? (a % b) | 0 : a % b;
          case "<": return a < b; case ">": return a > b; case "<=": return a <= b; case ">=": return a >= b;
          case "==": return a === b; case "!=": return a !== b;
          case "&": return typeof a === "boolean" ? a && b : a & b;
          case "|": return typeof a === "boolean" ? a || b : a | b;
          case "^": return typeof a === "boolean" ? a !== b : a ^ b;
          case "<<": return a << b; case ">>": return a >> b; case ">>>": return a >>> b;
        }
    }
    throw new Unsupported("cannot evaluate " + e[0]);
  }
  function assign(name, v, vt) {
    if (!(name in types)) throw new Unsupported("assignment to undeclared '" + name + "'");
    var t = types[name];
    if (t[0] === "A") { env[name] = v; return; }
    env[name] = t === "I" ? (vt === "D" ? toInt(v) : v | 0) : t === "D" ? +v : !!v;
    note(name, env[name]);
  }
  function exec(s) {
    switch (s.k) {
      case "block": s.body.forEach(exec); return;
      case "decl": tick(s.l0); s.vars.forEach(function (d) { types[d[0]] = s.type; env[d[0]] = s.type[0] === "A" ? null : s.type === "Z" ? false : 0; if (d[1]) assign(d[0], ev(d[1]), typeOf(d[1])); }); return;
      case "astore":
        tick(s.l0);
        var sa = arr(s.name), si = ev(s.idx), sv = ev(s.e);
        sa[index(sa, si)] = conv(sv, (types[s.name] || "AI").slice(1)); note(s.name + "[" + si + "]", sa[si]); return;
      case "assign": tick(s.l0); assign(s.name, ev(s.e), typeOf(s.e)); return;
      case "expr": tick(s.l0); ev(s.e); return;
      case "if": tick(s.l0); var ic = !!ev(s.cond); note(null, ic); if (ic) exec(s.then); else if (s.els) exec(s.els); return;
      case "loop":
        if (s.init) { tick(s.l0); exec(s.init); }
        var first = true;
        for (;;) {
          if (!(s.isDo && first)) { tick(s.l0); var lc = !!ev(s.cond); note(null, lc); if (!lc) break; }
          first = false;
          try { exec(s.body); } catch (x) { if (x instanceof Brk) break; if (!(x instanceof Cont)) throw x; }
          if (s.upd) { tick(s.l0); exec(s.upd); }
        }
        return;
      case "return": tick(s.l0); throw new Ret(s.e ? ev(s.e) : undefined);
      case "break": tick(s.l0); throw new Brk();
      case "continue": tick(s.l0); throw new Cont();
    }
  }
  var out;
  try { method.stmts.forEach(exec); out = {value: "(no return)"}; }
  catch (x) {
    if (x instanceof Ret) out = {value: fmt(x.v, method.ret)};
    else if (x instanceof JavaError) out = {value: x.name, error: true};
    else throw x;
  }
  out.trace = trace; out.steps = steps; out.notes = notes;
  return out;
}

function fmt(v, ret) {
  if (ret === "double" || ret === "float") {
    if (typeof v === "boolean") return String(v);
    if (Number.isNaN(v)) return "NaN";
    if (!isFinite(v)) return v > 0 ? "Infinity" : "-Infinity";
    if (Number.isInteger(v) && Math.abs(v) < 1e7) return v.toFixed(1);
    var s = String(v);
    return /e/.test(s) ? s.replace(/e\+?/, "E") : s;
  }
  return String(v);
}

// ---------------------------------------------------------------- inputs
// ranges (optional): {param: [lo, hi]}; a parameter with a range only gets values inside it
function inputSet(params, limit, consts, ranges) {
  limit = limit || 2500;
  var ints = [-100, -51, -50, -11, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3, 5, 7, 9, 10, 11, 12, 49, 50, 51, 99, 100];
  // constants that appear in the code, and their neighbours, are where boundaries usually are
  (consts || []).forEach(function (c) { [c - 1, c, c + 1, -c].forEach(function (v) { if (ints.indexOf(v) < 0 && Math.abs(v) <= 1000) ints.push(v); }); });
  ints.sort(function (x, y) { return x - y; });
  var dbls = [-100, -10.5, -2.5, -1, -0.5, 0, 0.5, 1, 2.5, 10.5, 100];
  var doms = params.map(function (p) {
    var r = ranges && ranges[p.name], d = p.type === "Z" ? [false, true] : p.type === "D" ? dbls : ints;
    if (!r || p.type === "Z") return d;
    var w = [];
    (consts || []).forEach(function (c) { [c - 1, c, c + 1].forEach(function (v) { if (w.indexOf(v) < 0) w.push(v); }); });
    d.concat(w, [r[0], r[0] + 1, r[1] - 1, r[1]]).forEach(function (v) { if (v >= r[0] && v <= r[1] && w.indexOf(v) < 0) w.push(v); });
    w = w.filter(function (v) { return v >= r[0] && v <= r[1]; });
    // and a spread across the range, so values far from the constants come up too
    for (var k = 1; k < 20; k++) { var v = r[0] + Math.round((r[1] - r[0]) * k / 20); if (w.indexOf(v) < 0) w.push(v); }
    return w.sort(function (x, y) { return x - y; });
  });
  var total = doms.reduce(function (a, d) { return a * d.length; }, 1), out = [];
  if (total <= limit) {
    (function rec(i, cur) {
      if (i === params.length) { out.push(Object.assign({}, cur)); return; }
      doms[i].forEach(function (v) { cur[params[i].name] = v; rec(i + 1, cur); });
    })(0, {});
    return out;
  }
  // mulberry32: deterministic and well mixed (a plain LCG's low bits cycle, so with 3+ parameters some values never came up)
  var seed = 12345;
  function rnd(n) {
    seed = (seed + 0x6D2B79F5) | 0;
    var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) % n);
  }
  var zero = {}; params.forEach(function (p) { zero[p.name] = p.type === "Z" ? false : 0; });
  out.push(zero);
  params.forEach(function (p, i) { doms[i].forEach(function (v) { var o = Object.assign({}, zero); o[p.name] = v; out.push(o); }); });
  while (out.length < limit) { var o = {}; params.forEach(function (p, i) { o[p.name] = doms[i][rnd(doms[i].length)]; }); out.push(o); }
  return out;
}

// ---------------------------------------------------------------- diff
function lcsOps(a, b) {
  var n = a.length, m = b.length, dp = [];
  for (var i = 0; i <= n; i++) { dp.push(new Int32Array(m + 1)); }
  for (i = n - 1; i >= 0; i--) for (var j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  var ops = []; i = 0; j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { ops.push(["=", i, j]); i++; j++; }
    else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) { ops.push(["+", null, j]); j++; }
    else { ops.push(["-", i, null]); i++; }
  }
  return ops;
}

var TOKRE = /[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|\S/g;
function tokSpans(line) { var out = [], m; TOKRE.lastIndex = 0; while ((m = TOKRE.exec(line))) out.push([m.index, m.index + m[0].length, m[0]]); return out; }

// rows [[oldLineIdx|null, newLineIdx|null]], changed token spans per side
function diffRows(oldText, newText) {
  var norm = function (l) { return stripComments(l).replace(/\b(?:oldV|newV)\b/g, "V").replace(/\s+/g, " ").trim() + "\u0000" + l.trim(); };
  var a = oldText.split("\n"), b = newText.split("\n");
  var na = a.map(function (l) { return l.replace(/\b(?:oldV|newV)\b/g, "V").replace(/\s+/g, " ").trim(); });
  var nb = b.map(function (l) { return l.replace(/\b(?:oldV|newV)\b/g, "V").replace(/\s+/g, " ").trim(); });
  var ops = lcsOps(na, nb), rows = [], lch = {}, rch = {}, k = 0;
  while (k < ops.length) {
    if (ops[k][0] === "=") { rows.push([ops[k][1], ops[k][2]]); k++; continue; }
    var dels = [], adds = [];
    while (k < ops.length && ops[k][0] !== "=") { if (ops[k][0] === "-") dels.push(ops[k][1]); else adds.push(ops[k][2]); k++; }
    for (var q = 0; q < Math.max(dels.length, adds.length); q++) {
      var l = q < dels.length ? dels[q] : null, r = q < adds.length ? adds[q] : null;
      rows.push([l, r]);
      if (l !== null && r !== null) {
        var ta = tokSpans(a[l]), tb = tokSpans(b[r]);
        lcsOps(ta.map(function (x) { return x[2]; }), tb.map(function (x) { return x[2]; })).forEach(function (o) {
          if (o[0] === "-") (lch[l] = lch[l] || []).push(ta[o[1]].slice(0, 2));
          if (o[0] === "+") (rch[r] = rch[r] || []).push(tb[o[2]].slice(0, 2));
        });
      } else if (l !== null) lch[l] = tokSpans(a[l]).map(function (x) { return x.slice(0, 2); });
      else rch[r] = tokSpans(b[r]).map(function (x) { return x.slice(0, 2); });
    }
  }
  return {rows: rows, lch: lch, rch: rch, ops: ops};
}

// ---------------------------------------------------------------- changes and their roles
function hunks(oldText, newText) {
  var a = oldText.split("\n"), b = newText.split("\n");
  var key = function (l) { return stripComments(l).replace(/\b(?:oldV|newV)\b/g, "V").replace(/\s+/g, " ").trim(); };
  var ops = lcsOps(a.map(key), b.map(key)), out = [], k = 0;
  while (k < ops.length) {
    if (ops[k][0] === "=") { k++; continue; }
    var h = {old: [], neu: []};
    while (k < ops.length && ops[k][0] !== "=") { if (ops[k][0] === "-") h.old.push(ops[k][1] + 1); else h.neu.push(ops[k][2] + 1); k++; }
    var before = k - h.old.length - h.neu.length - 1;
    h.oldAt = before >= 0 ? ops[before][1] + 1 : 0; h.newAt = before >= 0 ? ops[before][2] + 1 : 0;
    out.push(h);
  }
  return out;
}

function touches(stmts, lines) { var r = []; stmts.forEach(function (s, i) { if (lines.some(function (l) { return l >= s.l0 && l <= s.l1; })) r.push(i); }); return r; }

// opts.extra: more inputs to test (e.g. a counterexample found by ARDiff-lite)
function analyze(oldSrc, newSrc, opts) {
  var res = {error: null};
  try { res.mo = parseMethod(oldSrc); res.mn = parseMethod(newSrc); }
  catch (e) { if (e instanceof Unsupported) { res.error = e.message; return res; } throw e; }
  var mo = res.mo, mn = res.mn;
  if (mo.params.map(function (p) { return p.type; }).join() !== mn.params.map(function (p) { return p.type; }).join())
    { res.error = "old and new need the same parameter types"; return res; }
  // the method a line belongs to (by its body), on either side
  var within = function (m, l) { return m.all.filter(function (x) { return l >= x.lb && l <= x.le; })[0] || null; };
  // group changed lines by the top-level statements (of the method they are in) they touch
  var groups = [];
  hunks(oldSrc, newSrc).forEach(function (h) {
    var wo = h.old.length ? within(mo, h.old[0]) : within(mo, h.oldAt), wn = h.neu.length ? within(mn, h.neu[0]) : within(mn, h.newAt);
    var key = (wo || wn || mo).key;
    var om = mo.methods[key], nm = mn.methods[key];
    if (!om || !nm) { groups.push({key: key, missing: true, io: [], in_: [], posO: 0, posN: 0, oldLines: h.old, newLines: h.neu}); return; }
    var so = om.stmts, sn = nm.stmts;
    var io = touches(so, h.old), inn = touches(sn, h.neu);
    var comment = h.old.concat([]).length + h.neu.length > 0 && !io.length && !inn.length;
    if (comment) return;
    var posO = io.length ? io[0] : so.filter(function (s) { return s.l1 < h.oldAt + 1; }).length;
    var posN = inn.length ? inn[0] : sn.filter(function (s) { return s.l1 < h.newAt + 1; }).length;
    var last = groups[groups.length - 1];
    // same statement as the previous hunk, seen from either side (e.g. a deleted line and an added one in one if)
    var near = function (xs, ys) { return xs.some(function (i) { return ys.indexOf(i) >= 0; }); };
    if (last && last.key === key && (near(io, last.io) || near(inn, last.in_) || (!last.in_.length && near(inn, last.io)) || (!last.io.length && near(io, last.in_)))) {
      io.forEach(function (i) { if (last.io.indexOf(i) < 0) last.io.push(i); }); inn.forEach(function (i) { if (last.in_.indexOf(i) < 0) last.in_.push(i); });
      last.oldLines = last.oldLines.concat(h.old); last.newLines = last.newLines.concat(h.neu);
    } else groups.push({key: key, io: io, in_: inn, posO: posO, posN: posN, oldLines: h.old, newLines: h.neu});
  });
  groups.forEach(function (g) {
    if (g.missing) return;
    var so = mo.methods[g.key].stmts, sn = mn.methods[g.key].stmts;
    g.io.sort(function (x, y) { return x - y; }); g.in_.sort(function (x, y) { return x - y; });
    var span = function (st, idx) { var ls = []; idx.forEach(function (i) { for (var l = st[i].l0; l <= st[i].l1; l++) ls.push(l); }); return ls; };
    g.oldLines = span(so, g.io).length ? span(so, g.io) : g.oldLines;
    g.newLines = span(sn, g.in_).length ? span(sn, g.in_) : g.newLines;
  });
  // hybrid programs: old with only change g applied / new with change g reverted
  function splice(base, from, keepIdx, putIdx, pos) {
    var out = [], put = putIdx.map(function (i) { return from[i]; }), done = false;
    base.forEach(function (s, i) {
      if (keepIdx.indexOf(i) >= 0) { if (!done) { out = out.concat(put); done = true; } return; }
      if (!done && !keepIdx.length && i === pos) { out = out.concat(put); done = true; }
      out.push(s);
    });
    if (!done) out = out.concat(put);
    return out;
  }
  var consts = [];
  (stripComments(oldSrc) + "\n" + stripComments(newSrc)).replace(/\b\d+\b(?!\.)/g, function (m) { var v = +m; if (consts.indexOf(v) < 0) consts.push(v); return m; });
  var inputs = inputSet(mo.params, 2500, consts, opts && opts.ranges), keys = {}, extra = [];
  inputs.forEach(function (x) { keys[JSON.stringify(x)] = 1; });
  ((opts && opts.extra) || []).forEach(function (x) { if (!keys[JSON.stringify(x)]) { keys[JSON.stringify(x)] = 1; extra.push(x); } });
  // a hybrid may use a variable that only the other version declares: declare it as that version does
  function withDecls(stmts, other) {
    var have = {}; stmts.forEach(function (s) { if (s.k === "decl") s.vars.forEach(function (v) { have[v[0]] = 1; }); });
    var extra = other.filter(function (s) { return s.k === "decl" && s.vars.some(function (v) { return !have[v[0]]; }); });
    return extra.concat(stmts);
  }
  // a whole program: the compared method plus the methods it may call, with method `key`'s body replaced
  function program(base, key, stmts) {
    var ms = Object.assign({}, base.methods);
    if (key) ms[key] = Object.assign({}, ms[key], {stmts: stmts});
    return {stmts: ms[base.key].stmts, methods: ms};
  }
  function outcome(prog) {
    var m = {params: mo.params, ret: mo.ret, stmts: prog.stmts, methods: prog.methods};
    return inputs.map(function (inp) {
      try { return run(m, inp).value; } catch (e) { if (e instanceof Unsupported) return "?unsupported: " + e.message; throw e; }
    });
  }
  // time budget (the page runs this on every edit): old and new run input by input, in order (boundary
  // values first), until their share of the budget is used; the per-change hybrids then run on the same inputs.
  // ARDiff-lite's counterexamples are always run.
  var share = ((opts && opts.budgetMs) || 2000) * 2 / (2 + 2 * groups.length), t0 = Date.now(), base = [], full = [];
  var one = function (prog, inp) { try { return run({params: mo.params, ret: mo.ret, stmts: prog.stmts, methods: prog.methods}, inp).value; } catch (e) { if (e instanceof Unsupported) return "?unsupported: " + e.message; throw e; } };
  var po = program(mo), pn = program(mn);
  for (var k = 0; k < inputs.length; k++) {
    if (k >= 30 && Date.now() - t0 > share) { res.capped = inputs.length; inputs = inputs.slice(0, k); break; }
    base.push(one(po, inputs[k])); full.push(one(pn, inputs[k]));
  }
  extra.forEach(function (x) { inputs.push(x); base.push(one(po, x)); full.push(one(pn, x)); });
  var diffIdx = []; base.forEach(function (v, i) { if (v !== full[i]) diffIdx.push(i); });
  res.inputs = inputs; res.base = base; res.full = full; res.diffIdx = diffIdx;
  res.unsupported = base.concat(full).filter(function (v) { return typeof v === "string" && v.indexOf("?unsupported") === 0; })[0] || null;
  res.groups = groups.map(function (g) {
    if (g.missing) return {oldLines: g.oldLines, newLines: g.newLines, role: "isolate", nAlone: 0, nMatters: 0};
    var so = mo.methods[g.key].stmts, sn = mn.methods[g.key].stmts;
    var alone = outcome(program(mo, g.key, withDecls(splice(so, sn, g.io, g.in_, g.posO), sn)));
    var without = outcome(program(mn, g.key, withDecls(splice(sn, so, g.in_, g.io, g.posN), so)));
    var isBad = function (xs) { return xs.some(function (v) { return typeof v === "string" && v.indexOf("?unsupported") === 0; }); };
    var bad = isBad(alone) || isBad(without);
    // e.g. a new declaration: it can be added alone, but the new version cannot run without it
    var needed = !isBad(alone) && isBad(without);
    var aloneDiff = [], matters = [];
    alone.forEach(function (v, i) { if (v !== base[i]) aloneDiff.push(i); });
    without.forEach(function (v, i) { if (v !== full[i]) matters.push(i); });
    var role;
    if (needed) role = "together";
    else if (bad) role = "isolate";
    else if (!aloneDiff.length && !matters.length) role = "none";
    else if (aloneDiff.length && !diffIdx.length) role = "undone";
    else if (aloneDiff.length) role = "changes";
    else role = "together";
    var ex = aloneDiff.filter(function (i) { return diffIdx.indexOf(i) >= 0; })[0];
    if (ex === undefined) ex = aloneDiff[0];
    return {oldLines: g.oldLines, newLines: g.newLines, role: role, nAlone: aloneDiff.length, nMatters: matters.length, example: ex};
  });
  // "undone by" / "together with": which other changes interact
  res.groups.forEach(function (g, k) {
    if (g.role === "undone" || g.role === "together") {
      g.with = res.groups.map(function (h, j) { return j; }).filter(function (j) { return j !== k && res.groups[j].role !== "none"; });
      if (!g.with.length) g.with = res.groups.map(function (h, j) { return j; }).filter(function (j) { return j !== k; });
    }
  });
  return res;
}

// per source line of every method: the variables it reads and writes, and the line of the condition (if / loop)
// it runs under; used to follow data and control dependences along a run
function lineDeps(method) {
  var out = {};
  function vars(node, r, w) {
    if (!Array.isArray(node)) return;
    if (node[0] === "var") r[node[1]] = 1;
    else if (node[0] === "assignx") { w[node[1]] = 1; vars(node[2], r, w); return; }
    else if (node[0] === "preinc" || node[0] === "postinc") { r[node[1]] = 1; w[node[1]] = 1; return; }
    else if (node[0] === "aget") r[node[1]] = 1;
    node.forEach(function (x) { if (Array.isArray(x)) vars(x, r, w); });
  }
  function at(l, parent) { return out[l] = out[l] || {r: {}, w: {}, parent: parent}; }
  function walk(s, parent) {
    if (!s) return;
    var d;
    switch (s.k) {
      case "block": s.body.forEach(function (x) { walk(x, parent); }); return;
      case "decl": d = at(s.l0, parent); s.vars.forEach(function (v) { d.w[v[0]] = 1; if (v[1]) vars(v[1], d.r, d.w); }); return;
      case "assign": d = at(s.l0, parent); d.w[s.name] = 1; vars(s.e, d.r, d.w); return;
      case "astore": d = at(s.l0, parent); d.w[s.name] = 1; d.r[s.name] = 1; vars(s.idx, d.r, d.w); vars(s.e, d.r, d.w); return;
      case "expr": case "return": d = at(s.l0, parent); if (s.e) vars(s.e, d.r, d.w); return;
      case "if": d = at(s.l0, parent); vars(s.cond, d.r, d.w); walk(s.then, s.l0); walk(s.els, s.l0); return;
      case "loop":
        d = at(s.l0, parent); vars(s.cond, d.r, d.w);
        [s.init, s.upd].forEach(function (x) { if (x) { (x.k === "block" ? x.body : [x]).forEach(function (y) { if (y.k === "assign" || y.k === "decl") { if (y.k === "assign") { d.w[y.name] = 1; vars(y.e, d.r, d.w); } else y.vars.forEach(function (v) { d.w[v[0]] = 1; if (v[1]) vars(v[1], d.r, d.w); }); } }); } });
        walk(s.body, s.l0); return;
    }
  }
  (method.all || [method]).forEach(function (m) { m.stmts.forEach(function (x) { walk(x, null); }); });
  return out;
}

root.Engine = {lineDeps: lineDeps, numLit: numLit, MATHC: MATHC, parseMethod: parseMethod, run: run, analyze: analyze, diffRows: diffRows, inputSet: inputSet, Unsupported: Unsupported, lcsOps: lcsOps, stripComments: stripComments};
})(typeof window !== "undefined" ? window : globalThis);
