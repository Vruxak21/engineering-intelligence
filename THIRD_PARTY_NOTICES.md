# Third-party notices

Revfolio's code index (IDX-001) loads the files below at run time. They come unchanged from the npm packages `web-tree-sitter` 0.27.3 and `@vscode/tree-sitter-wasm` 0.3.1, and the SHA-256 values of the runtime's and the grammars' WebAssembly files are pinned in `packages/indexing/src/grammars.ts`; the runtime's JavaScript is covered by `pnpm-lock.yaml`. Keep this file with every copy of Revfolio that contains these packages.

Other dependencies carry their licences in their own packages.

| Component                                                                                           | Copyright                                  | Licence       |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------- |
| [`web-tree-sitter`](https://github.com/tree-sitter/tree-sitter) and Tree-sitter                     | Copyright (c) 2018 Max Brunsfeld           | MIT           |
| [`@vscode/tree-sitter-wasm`](https://github.com/microsoft/vscode-tree-sitter-wasm) (the bundle)     | Copyright (c) Microsoft Corporation        | MIT           |
| [`tree-sitter-typescript`](https://github.com/tree-sitter/tree-sitter-typescript) (TypeScript, TSX) | Copyright (c) 2017 Max Brunsfeld           | MIT           |
| [`tree-sitter-javascript`](https://github.com/tree-sitter/tree-sitter-javascript)                   | Copyright (c) 2014 Max Brunsfeld           | MIT           |
| [`tree-sitter-python`](https://github.com/tree-sitter/tree-sitter-python)                           | Copyright (c) 2016 Max Brunsfeld           | MIT           |
| [`tree-sitter-go`](https://github.com/tree-sitter/tree-sitter-go)                                   | Copyright (c) 2014 Max Brunsfeld           | MIT           |
| [`tree-sitter-java`](https://github.com/tree-sitter/tree-sitter-java)                               | Copyright (c) 2017 Ayman Nadeem            | MIT           |
| [Emscripten](https://github.com/emscripten-core/emscripten) support code inside `web-tree-sitter`   | Copyright (c) 2010-2014 Emscripten authors | MIT (or NCSA) |
| Parts of ICU inside Tree-sitter (`lib/src/unicode`)                                                 | Copyright (c) 1991-2019 Unicode, Inc.      | Unicode (ICU) |

The bundle does not state the grammars' versions.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Unicode (ICU)

COPYRIGHT AND PERMISSION NOTICE (ICU 58 and later)

Copyright © 1991-2019 Unicode, Inc. All rights reserved.
Distributed under the Terms of Use in https://www.unicode.org/copyright.html.

Permission is hereby granted, free of charge, to any person obtaining
a copy of the Unicode data files and any associated documentation
(the "Data Files") or Unicode software and any associated documentation
(the "Software") to deal in the Data Files or Software
without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, and/or sell copies of
the Data Files or Software, and to permit persons to whom the Data Files
or Software are furnished to do so, provided that either
(a) this copyright and permission notice appear with all copies
of the Data Files or Software, or
(b) this copyright and permission notice appear in associated
Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT OF THIRD PARTY RIGHTS.
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS
NOTICE BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL
DAMAGES, OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE,
DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THE DATA FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder
shall not be used in advertising or otherwise to promote the sale,
use or other dealings in these Data Files or Software without prior
written authorization of the copyright holder.
