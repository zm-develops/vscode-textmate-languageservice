'use strict';

import * as vscode from 'vscode';
import type * as vscodeTextmateWasm from 'vscode-textmate/wasm';

import { isGrammarLanguageDefinition, isGrammarInjectionContribution, ContributorData } from './util/contributes';
import { loadJsonFile, readFileText } from './util/loader';
import { TextmateScopeSelector, TextmateScopeSelectorMap } from './util/selectors';
import { getTextmateWasm } from './util/textmate';
import { getOniguruma } from './util/oniguruma';
import { ConfigData } from './config';
import { generators } from './services/generators';
import { ResolverService } from './services/resolver';
import { TokenizerService } from './services/tokenizer';
import { OutlineService } from './services/outline';
import { DocumentService } from './services/document';
import { TextmateFoldingRangeProvider } from './folding';
import { TextmateDefinitionProvider } from './definition';
import { TextmateDocumentSymbolProvider } from './document-symbol';
import { TextmateWorkspaceSymbolProvider } from './workspace-symbol';
import { getScopeInformationAtPosition, getTokenInformationAtPosition, getScopeRangeAtPosition, getGrammarContribution, getLanguageConfiguration, getLanguageContribution, getContributorExtension } from './api';

import type { ConfigJson } from './config';
import type { ExtensionManifest, ExtensionContributions, ExtensionManifestContributionKey, GrammarDefinition, GrammarInjectionContribution, GrammarLanguageDefinition, ConfigurationPaths, LanguageDefinition, EmbeddedLanguagesDefinition, TokenTypeDefinition } from './util/contributes';
import type { GeneratorCollection } from './services/generators';
import type { TextmateToken } from './services/tokenizer';
import { IndentationService } from './services/indentation';
import { ConfigSymbolService } from './services/symbol';

const _private = Symbol('private');

interface Private {
	textmateWasmPromise?: Promise<vscodeTextmateWasm.ITextMateWasm>;
	configPromise?: Promise<ConfigData>;
	grammarPromise?: Promise<vscodeTextmateWasm.Grammar>;

	tokenService?: TokenizerService;
	indentationService?: IndentationService;
	outlineService?: OutlineService;
	documentService?: DocumentService;

	foldingRangeProvider?: TextmateFoldingRangeProvider;
	documentSymbolProvider?: TextmateDocumentSymbolProvider;
	workspaceSymbolProvider?: TextmateWorkspaceSymbolProvider;
	definitionProvider?: TextmateDefinitionProvider;
}

void getTextmateWasm();

export default class TextmateLanguageService {
	public static utils = {
		ContributorData,
		ResolverService,
		TextmateScopeSelector,
		TextmateScopeSelectorMap,
		getOniguruma,
		getTextmateWasm,
		isGrammarInjectionContribution,
		isGrammarLanguageDefinition,
		loadJsonFile,
		readFileText
	};

	public static api = {
		getContributorExtension,
		getGrammarContribution,
		getLanguageConfiguration,
		getLanguageContribution,
		getScopeInformationAtPosition,
		getScopeRangeAtPosition,
		getTokenInformationAtPosition
	};

	public textmateWasm!: vscodeTextmateWasm.ITextMateWasm;
	public resolver!: ResolverService;

	// In order to support default class export cleanly, we use Symbol private keyword.
	// Refs: microsoft/TypeScript#30355
	private [_private]: Private;

	/**
	 * @param {string} languageId Language ID of grammar contribution in VS Code.
	 * @param {vscode.ExtensionContext} context Extension context from `activate` entrypoint export.
	 */
	constructor(public readonly languageId: string, public readonly context?: vscode.ExtensionContext) {
		this[_private] = {};
		void this.setupTextmateWasm();
		void this.setupGrammar();
		void this.setupConfig();
		generators.set(languageId, this);
	}

	public async initTokenService(): Promise<TokenizerService> {
		if (this[_private].tokenService) {
			return this[_private].tokenService;
		}
		if (!this[_private].textmateWasmPromise) {
			await this.setupTextmateWasm();
		}
		if (!this[_private].grammarPromise) {
			await this.setupGrammar();
		}

		const textmateWasm = await this[_private].textmateWasmPromise!;
		const grammar = await this[_private].grammarPromise!;
		this[_private].tokenService = new TokenizerService(textmateWasm, grammar);

		return this[_private].tokenService;
	}


	public async initIndentationService(): Promise<IndentationService> {
		if (this[_private].indentationService) {
			return this[_private].indentationService;
		}
		const config = await this[_private].configPromise!;
		const tokenizer = await this.initTokenService();
		this[_private].indentationService = new IndentationService(config, tokenizer);

		return this[_private].indentationService;
	}

	public async initOutlineService(): Promise<OutlineService> {
		if (this[_private].outlineService) {
			return this[_private].outlineService;
		}

		const config = await this[_private].configPromise!;
		const tokenService = await this.initTokenService();
		const symbolService = new ConfigSymbolService(config, tokenService);
		const indentationService = await this.initIndentationService();
		this[_private].outlineService = new OutlineService(config, symbolService, indentationService);

		return this[_private].outlineService;
	}

	public async initDocumentService(): Promise<DocumentService> {
		if (this[_private].documentService) {
			return this[_private].documentService;
		}

		const id = this.languageId;
		const config = await this[_private].configPromise!;
		this[_private].documentService = new DocumentService(id, config);

		return this[_private].documentService;
	}

	public async createFoldingRangeProvider(): Promise<TextmateFoldingRangeProvider> {
		if (this[_private].foldingRangeProvider) {
			return this[_private].foldingRangeProvider;
		}

		const config = await this[_private].configPromise!;
		const tokenService = await this.initTokenService();
		const indentationService = await this.initIndentationService();
		const outlineService = await this.initOutlineService();
		this[_private].foldingRangeProvider = new TextmateFoldingRangeProvider(
			config,
			tokenService,
			indentationService,
			outlineService
		);

		return this[_private].foldingRangeProvider;
	}

	public async createDocumentSymbolProvider(): Promise<TextmateDocumentSymbolProvider> {
		if (this[_private].documentSymbolProvider) {
			return this[_private].documentSymbolProvider;
		}

		const outlineService = await this.initOutlineService();
		this[_private].documentSymbolProvider = new TextmateDocumentSymbolProvider(outlineService);

		return this[_private].documentSymbolProvider;
	}

	public async createWorkspaceSymbolProvider(): Promise<TextmateWorkspaceSymbolProvider> {
		if (this[_private].workspaceSymbolProvider) {
			return this[_private].workspaceSymbolProvider;
		}

		const documentService = await this.initDocumentService();
		const documentSymbolProvider = await this.createDocumentSymbolProvider();
		this[_private].workspaceSymbolProvider = new TextmateWorkspaceSymbolProvider(
			documentService,
			documentSymbolProvider
		);

		return this[_private].workspaceSymbolProvider;
	}

	public async createDefinitionProvider(): Promise<TextmateDefinitionProvider> {
		if (this[_private].definitionProvider) {
			return this[_private].definitionProvider;
		}

		const config = await this[_private].configPromise!;
		const outlineService = await this.initOutlineService();
		this[_private].definitionProvider = new TextmateDefinitionProvider(config, outlineService);

		return this[_private].definitionProvider;
	}

	private async setupTextmateWasm(): Promise<vscodeTextmateWasm.ITextMateWasm> {
		if (this[_private].textmateWasmPromise) {
			return this[_private].textmateWasmPromise;
		}

		this[_private].textmateWasmPromise = getTextmateWasm();

		return this[_private].textmateWasmPromise;
	}

	private async setupGrammar(): Promise<vscodeTextmateWasm.Grammar> {
		if (this[_private].grammarPromise) {
			return this[_private].grammarPromise;
		}

		const textmateWasm = await this.setupTextmateWasm();

		const resolver = new ResolverService(textmateWasm, this.context);

		const registry = new textmateWasm.Registry(resolver);

		const extension = this.context?.extension || resolver.getExtensionFromLanguageId(this.languageId)!;
		const manifest = extension?.packageJSON as ExtensionManifest | undefined;

		if (this.languageId !== 'plaintext' && !manifest) {
			throw new Error('could not find extension contributing language ID "' + this.languageId + '"');
		}

		const grammarData = resolver.getGrammarDefinitionFromLanguageId(this.languageId);
		this[_private].grammarPromise = registry.loadGrammarWithConfiguration(
			grammarData.scopeName,
			resolver.getEncodedLanguageId(this.languageId)!,
			{
				balancedBracketSelectors: grammarData.balancedBracketSelectors,
				embeddedLanguages: resolver.getEmbeddedLanguagesFromLanguageId(this.languageId),
				tokenTypes: resolver.getTokenTypesFromLanguageId(this.languageId),
				unbalancedBracketSelectors: grammarData.unbalancedBracketSelectors,
			}
		)! as Promise<vscodeTextmateWasm.Grammar>;
		return this[_private].grammarPromise;
	}

	private async setupConfig(): Promise<ConfigData> {
		if (this[_private].configPromise) {
			return this[_private].configPromise;
		}

		const contributes = new ContributorData(this.context);

		const languageData = contributes.getLanguageDefinitionFromId(this.languageId);

		const extension = this.context?.extension || contributes.getExtensionFromLanguageId(this.languageId)!;
		const manifest = extension?.packageJSON as ExtensionManifest | undefined;


		if (this.languageId !== 'plaintext') {
			const paths = (manifest || {})['textmate-languageservices'] || {};
			const filepath = paths[this.languageId] || './textmate-configuration.json';

			const uri = vscode.Uri.joinPath(extension.extensionUri, filepath);
			this[_private].configPromise = loadJsonFile<ConfigJson>(uri, '{}')
				.then(json => new ConfigData(json, languageData))
				.catch(() => new ConfigData({}, languageData));
		} else {
			this[_private].configPromise = Promise.resolve(new ConfigData({}, languageData));
		}

		return this[_private].configPromise;
	}
}

export type {
	TextmateToken, ConfigData, ConfigJson, ExtensionManifest,
	GrammarLanguageDefinition, GrammarInjectionContribution, GrammarDefinition, LanguageDefinition,
	EmbeddedLanguagesDefinition, TokenTypeDefinition, ExtensionContributions, ConfigurationPaths,
	ExtensionManifestContributionKey, DocumentService, GeneratorCollection, OutlineService,
};
