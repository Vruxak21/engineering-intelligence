package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

type R struct {
	File string
	Syms [][]any
	Imps [][]any
}

func main() {
	root := "/usr/local/go/src"
	enc := json.NewEncoder(os.Stdout)
	filepath.WalkDir(root, func(p string, d fs.DirEntry, e error) error {
		if e != nil {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if !strings.HasSuffix(p, ".go") || strings.Contains(p, "/testdata/") {
			return nil
		}
		b, _ := os.ReadFile(p)
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, p, b, parser.SkipObjectResolution)
		if err != nil {
			return nil
		}
		r := R{File: p[len(root)+1:], Syms: [][]any{}, Imps: [][]any{}}
		ln := func(x token.Pos) int { return fset.PositionFor(x, false).Line }
		ex := func(n string) bool { return unicode.IsUpper([]rune(n)[0]) }
		add := func(k, n, q string, a, z token.Pos) { r.Syms = append(r.Syms, []any{k, n, q, ln(a), ln(z - 1), ex(n)}) }
		for _, i := range f.Imports {
			v := ""
			if i.Name != nil {
				v = i.Name.Name
			}
			r.Imps = append(r.Imps, []any{i.Path.Value[1 : len(i.Path.Value)-1], v, ln(i.Pos())})
		}
		for _, dd := range f.Decls {
			if g, ok := dd.(*ast.GenDecl); ok && g.Tok == token.CONST {
				for _, s := range g.Specs {
					v := s.(*ast.ValueSpec)
					for _, n := range v.Names {
						if n.Name != "_" {
							add("constant", n.Name, n.Name, v.Pos(), v.End())
						}
					}
				}
			}
		}
		ast.Inspect(f, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.FuncDecl:
				if x.Recv == nil {
					add("function", x.Name.Name, x.Name.Name, x.Pos(), x.End())
				} else {
					t := x.Recv.List[0].Type
					for {
						switch y := t.(type) {
						case *ast.StarExpr:
							t = y.X
							continue
						case *ast.ParenExpr:
							t = y.X
							continue
						case *ast.IndexExpr:
							t = y.X
							continue
						case *ast.IndexListExpr:
							t = y.X
							continue
						}
						break
					}
					o := ""
					if id, ok := t.(*ast.Ident); ok {
						o = id.Name
					}
					add("method", x.Name.Name, o+"."+x.Name.Name, x.Pos(), x.End())
				}
			case *ast.TypeSpec:
				k := "type"
				if _, ok := x.Type.(*ast.StructType); ok {
					k = "struct"
				}
				if _, ok := x.Type.(*ast.InterfaceType); ok {
					k = "interface"
				}
				add(k, x.Name.Name, "", x.Pos(), x.End())
			case *ast.InterfaceType:
				for _, m := range x.Methods.List {
					if _, ok := m.Type.(*ast.FuncType); ok && len(m.Names) > 0 {
						add("method", m.Names[0].Name, "", m.Pos(), m.End())
					}
				}
			}
			return true
		})
		enc.Encode(r)
		return nil
	})
}
