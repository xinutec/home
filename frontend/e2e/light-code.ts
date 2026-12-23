// What a bake's light is computed by, as text to key it with: the code of the named
// declarations and of every declaration they use, across the files they import.
// Not the files' own text, which a comment, a new unrelated function or a constant
// moved to another file changes while the light stays the same, each costing a
// whole bake; and not one file's, which misses what it imports.
//
// A package (three, three-mesh-bvh) is left out: an upgrade is not known to change
// the light, and asks for --full where it does.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';

interface Module {
	/** Each top-level declaration's statement, by the names it declares. */
	declared: Map<string, ts.Statement>;
	/** Each name imported from a file beside it: which file, and its name there. */
	imported: Map<string, { file: string; name: string }>;
}

/** The code `names` in `entry` run, without comments, layout, types or imports. */
export function codeOf(entry: string, names: string[]): string {
	const modules = new Map<string, Module>();
	const code = new Map<ts.Statement, string>();
	const visit = (file: string, name: string): void => {
		let m = modules.get(file);
		if (!m) modules.set(file, (m = load(file)));
		const from = m.imported.get(name);
		if (from) return visit(from.file, from.name);
		const statement = m.declared.get(name);
		if (!statement || code.has(statement)) return;
		code.set(statement, plain(statement));
		for (const used of usedBy(statement)) visit(file, used);
	};
	for (const name of names) {
		visit(entry, name);
		if (!modules.get(entry)?.declared.has(name)) throw new Error(`${entry} declares no ${name}`);
	}
	return [...code.values()].sort().join('\n');
}

function load(file: string): Module {
	const source = ts.createSourceFile(
		file,
		readFileSync(file, 'utf8'),
		ts.ScriptTarget.ESNext,
		true,
	);
	const m: Module = { declared: new Map(), imported: new Map() };
	for (const s of source.statements) {
		if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
			const from = s.moduleSpecifier.text;
			const named = s.importClause?.namedBindings;
			if (!from.startsWith('.') || !named || !ts.isNamedImports(named)) continue;
			const target = join(dirname(file), from.endsWith('.ts') ? from : `${from}.ts`);
			for (const e of named.elements)
				m.imported.set(e.name.text, { file: target, name: (e.propertyName ?? e.name).text });
		} else if (ts.isVariableStatement(s)) {
			for (const d of s.declarationList.declarations)
				for (const name of boundBy(d.name)) m.declared.set(name, s);
		} else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name)
			m.declared.set(s.name.text, s);
	}
	return m;
}

function boundBy(name: ts.BindingName): string[] {
	if (ts.isIdentifier(name)) return [name.text];
	return name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : boundBy(e.name)));
}

/** Every name `node` may use from outside itself: a local of the same name counts
 *  too, which can only make the key change more often than it must. */
function usedBy(node: ts.Node): Set<string> {
	const out = new Set<string>();
	const walk = (n: ts.Node): void => {
		if (ts.isTypeNode(n)) return;
		if (ts.isIdentifier(n)) out.add(n.text);
		else if (ts.isPropertyAccessExpression(n)) walk(n.expression);
		else ts.forEachChild(n, walk);
	};
	walk(node);
	return out;
}

/** A statement as JavaScript, less its comments (a shader's too, in its string) and
 *  layout, and whether it is exported. */
function plain(s: ts.Statement): string {
	return ts
		.transpileModule(s.getText(), {
			compilerOptions: {
				target: ts.ScriptTarget.ESNext,
				module: ts.ModuleKind.ESNext,
				removeComments: true,
			},
		})
		.outputText.replace(/^"use strict";\s*/, '')
		.replace(/^export /, '')
		.replace(/\/\/[^\n]*/g, '')
		.replace(/\s+/g, ' ')
		.replace(/ ?` ?/g, '`')
		.trim();
}
