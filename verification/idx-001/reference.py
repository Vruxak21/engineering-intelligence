import ast,os,sysconfig,json,re
root=sysconfig.get_paths()['stdlib'];o=__import__('sys').stdout
for d,ds,fs in os.walk(root):
    ds[:]=[x for x in ds if x not in('site-packages','__pycache__')]
    for f in sorted(fs):
        if not f.endswith('.py'):continue
        p=os.path.join(d,f)
        try: b=open(p,'rb').read(); b.decode('utf8'); t=ast.parse(b)
        except Exception: continue
        if b"\f" in b or re.search(rb'\r(?!\n)',b): continue
        r=[];im=[]
        def go(n,c):
            for x in ast.iter_child_nodes(n):
                if isinstance(x,(ast.FunctionDef,ast.AsyncFunctionDef)):
                    r.append([('constructor' if x.name=='__init__' else 'method') if c else 'function',x.name,'',x.lineno,x.end_lineno]);go(x,False)
                elif isinstance(x,ast.TypeAlias): r.append(['type',x.name.id,'',x.lineno,x.end_lineno])
                elif isinstance(x,ast.ClassDef): r.append(['class',x.name,'',x.lineno,x.end_lineno]);go(x,True)
                elif isinstance(x,ast.Import): im.extend([a.name,a.lineno and x.lineno] for a in x.names);
                elif isinstance(x,ast.ImportFrom): im.append(['.'*x.level+(x.module or ''),x.lineno])
                else: go(x,c)
        go(t,False)
        for x in t.body:
            ts=x.targets if isinstance(x,ast.Assign) else [x.target] if isinstance(x,ast.AnnAssign) else []
            for y in ts:
                if isinstance(y,ast.Name) and re.match(r'^_*[A-Z][A-Z0-9_]*$',y.id): r.append(['constant',y.id,'',x.lineno,x.end_lineno])
        o.write(json.dumps({'File':os.path.relpath(p,root),'Syms':r,'Imps':im})+'\n')
