/// <reference path="../../typings/imports.d.ts"/>
/* --------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 * -------------------------------------------------------------------------------------------*/
/* eslint-disable no-console */
'use strict';

import * as vscodeTextmate from 'vscode-textmate/wasm';

// Use webpack + encoded-uint8array-loader to generate a `Uint8Array` WASM module.
// This is not streaming :[ but vscode libs must bundle WASM deps to support web ecosystem.
// Extension alternative is using copy-webpack-plugin + fetch to include the WASM file.
// TODO: use data URI and native node 18.x fetch for streaming compilation.
import * as data from '../../node_modules/vscode-textmate/release/wasm/vscode-textmate.wasm';

let textmateWasmLib: vscodeTextmate.ITextMateWasm | null = null;

export async function getTextmateWasm(): Promise<vscodeTextmate.ITextMateWasm> {
	if (textmateWasmLib) {
		return textmateWasmLib;
	}
	textmateWasmLib = await vscodeTextmate.loadWASM({
		data,
		print: (text) => console.log(text),
		printErr: (text) => console.error(text)
	});
	return textmateWasmLib;
}
