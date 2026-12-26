import com.sun.source.tree.*; import com.sun.source.util.*; import javax.tools.*; import java.nio.file.*; import java.util.*; import java.io.*; import javax.lang.model.element.Modifier; import java.net.URI;
public class Reference { static String q(String s){return "\""+s.replace("\\","\\\\").replace("\"","\\\"")+"\"";}
 public static void main(String[] a) throws Exception { Path root=Path.of(a[0]); JavaCompiler c=ToolProvider.getSystemJavaCompiler(); PrintWriter out=new PrintWriter(new BufferedWriter(new OutputStreamWriter(System.out,"UTF-8")));
  List<Path> files; try(var s=Files.walk(root)){files=s.filter(p->p.toString().endsWith(".java")).sorted().toList();}
  for(Path p:files){ if(p.endsWith("module-info.java")||p.endsWith("package-info.java"))continue; String src=Files.readString(p); var bad=new boolean[1];
   var fo=new SimpleJavaFileObject(URI.create("string:///X.java"),JavaFileObject.Kind.SOURCE){public CharSequence getCharContent(boolean b){return src;}};
   JavacTask t=(JavacTask)c.getTask(null,null,d->{if(d.getKind()==Diagnostic.Kind.ERROR)bad[0]=true;},List.of("-proc:none"),null,List.of(fo)); CompilationUnitTree u=t.parse().iterator().next(); if(bad[0])continue;
   SourcePositions sp=Trees.instance(t).getSourcePositions(); LineMap lm=u.getLineMap(); StringBuilder sy=new StringBuilder(),im=new StringBuilder();
   for(ImportTree i:u.getImports()) im.append(im.length()>0?",":"").append("["+q(i.getQualifiedIdentifier().toString())+","+lm.getLineNumber(sp.getStartPosition(u,i))+"]");
   new TreePathScanner<Void,String>(){
    void add(String k,String n,Tree x,boolean pub){ long s=sp.getStartPosition(u,x),e=sp.getEndPosition(u,x); if(s<0||e<0)return; sy.append(sy.length()>0?",":"").append("["+q(k)+","+q(n)+",\"\","+lm.getLineNumber(s)+","+lm.getLineNumber(e-1)+","+pub+"]"); }
    public Void visitClass(ClassTree x,String own){ String k=switch(x.getKind()){case INTERFACE,ANNOTATION_TYPE->"interface";case ENUM->"enum";default->"class";}; if(x.getSimpleName().length()>0) add(k,x.getSimpleName().toString(),x,x.getModifiers().getFlags().contains(Modifier.PUBLIC)||"interface".equals(own)&&!x.getModifiers().getFlags().contains(Modifier.PRIVATE)); return super.visitClass(x,k+(x.getSimpleName().length()>0?"":"")) ; }
    public Void visitMethod(MethodTree x,String own){ boolean ctor=x.getName().contentEquals("<init>"); if(!(ctor&&sp.getEndPosition(u,x)<0)) { String cn=""; if(ctor){ var pp=getCurrentPath().getParentPath().getLeaf(); cn=((ClassTree)pp).getSimpleName().toString(); } add(ctor?"constructor":"method",ctor?cn:x.getName().toString(),x,x.getModifiers().getFlags().contains(Modifier.PUBLIC)||"interface".equals(own)&&!x.getModifiers().getFlags().contains(Modifier.PRIVATE)); } return super.visitMethod(x,"m"); }
   }.scan(u,"");
   out.println("{\"File\":"+q(root.relativize(p).toString())+",\"Syms\":["+sy+"],\"Imps\":["+im+"]}"); } out.flush(); } }
