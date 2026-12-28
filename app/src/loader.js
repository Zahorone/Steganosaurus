(function (global) {
  'use strict';
  const ORDER = ['image', 'sg1', 'sg2', 'steg'];
  const ID = '[A-Za-z_$][\\w$]*';
  const RE_IMPORT_NS = new RegExp('^import \\* as (' + ID + ") from '\\./([a-z0-9]+)\\.js';\\s*$");
  const RE_IMPORT_NAMED = new RegExp("^import \\{([^}]*)\\} from '\\./([a-z0-9]+)\\.js';\\s*$");
  const RE_REEXPORT = new RegExp("^export \\{([^}]*)\\} from '\\./([a-z0-9]+)\\.js';\\s*$");
  const RE_DECL = new RegExp('^export (?:const|let|class|function|async function) (' + ID + ')(?![\\w$])');
  const RE_IDENT = new RegExp('^' + ID + '$');
  const RE_OTHER = /^\s*(import|export)\b|\bimport\s*\(|\bimport\.meta\b/;

  function names(list, where) {
    return list.split(',').map((s) => s.trim()).filter((s) => s.length).map((n) => {
      if (!RE_IDENT.test(n)) throw new Error(where + ': nepodporovaný import/export „' + n + '“');
      return n;
    });
  }

  /** Jeden modul → text funkcie, ktorá vráti zmrazený menný priestor. Riadky sa zachovajú (rovnaké čísla riadkov). */
  function transform(name, src, known) {
    const exported = [], reexported = [];
    const dep = (d, where) => {
      if (known.indexOf(d) < 0) throw new Error(where + ': import modulu „' + d + '“, ktorý nie je načítaný pred ním');
      return '__mods[' + JSON.stringify(d) + ']';
    };
    const lines = src.split('\n').map((line, i) => {
      const where = name + '.js:' + (i + 1);
      let m;
      if ((m = RE_IMPORT_NS.exec(line))) return 'const ' + m[1] + ' = ' + dep(m[2], where) + ';';
      if ((m = RE_IMPORT_NAMED.exec(line))) {
        const ns = names(m[1], where);
        return 'const { ' + ns.join(', ') + ' } = __need(' + dep(m[2], where) + ', ' + JSON.stringify(ns) + ', ' + JSON.stringify(where) + ');';
      }
      if ((m = RE_REEXPORT.exec(line))) {
        const d = dep(m[2], where);
        for (const n of names(m[1], where)) reexported.push([n, d, where]);
        return '';
      }
      if ((m = RE_DECL.exec(line))) { exported.push(m[1]); return line.slice('export '.length); }
      if (RE_OTHER.test(line)) throw new Error(where + ': nepodporovaný import/export');
      return line;
    });
    const all = exported.concat(reexported.map((r) => r[0]));
    if (new Set(all).size !== all.length) throw new Error(name + '.js: duplicitný export');
    const ns = exported.map((n) => JSON.stringify(n) + ': ' + n)
      .concat(reexported.map(([n, d, w]) => JSON.stringify(n) + ': __need(' + d + ', ' + JSON.stringify([n]) + ', ' + JSON.stringify(w) + ')[' + JSON.stringify(n) + ']'));
    return '__mods[' + JSON.stringify(name) + '] = (function (__mods, __need) {\n\'use strict\';\n' + lines.join('\n') +
      '\nreturn Object.freeze(Object.assign(Object.create(null), {' + ns.join(', ') + '}));\n})(__mods, __need);\n';
  }

  /** texts = {image, sg1, sg2, steg} (text modulov) → text klasického skriptu. */
  function bundle(texts) {
    const parts = [];
    ORDER.forEach((name, i) => {
      if (typeof texts[name] !== 'string' || !texts[name].length) throw new Error('chýba modul ' + name);
      parts.push(transform(name, texts[name], ORDER.slice(0, i)));
    });
    return '(function (global) {\n\'use strict\';\nconst __mods = Object.create(null);\n' +
      'const __need = (mod, list, where) => { for (const n of list) if (!(n in mod)) throw new Error(where + \': modul neexportuje \' + n); return mod; };\n' +
      parts.join('') + 'global.SGModules = Object.freeze(__mods);\n})(typeof globalThis !== \'undefined\' ? globalThis : self);\n';
  }

  global.SGLoader = Object.freeze({ ORDER, transform, bundle });
})(typeof globalThis !== 'undefined' ? globalThis : self);
