import ast
import json
import sys
from typing import Any, Dict, List, Optional

def issue(_type, severity, title, message, line=None, col_start=None, col_end=None):
    return {
        "type": _type,
        "severity": severity,
        "title": title,
        "message": message,
        "lineStart": line,
        "lineEnd": line,
        "colStart": col_start,
        "colEnd": col_end,
    }


class StaticVisitor(ast.NodeVisitor):
    def __init__(self):
        self.issues: List[Dict[str, Any]] = []

    def visit_While(self, node: ast.While):
        # Detect: while True with no obvious break
        if isinstance(node.test, ast.Constant) and node.test.value is True:
            has_break = any(isinstance(n, ast.Break) for n in ast.walk(node))
            if not has_break:
                self.issues.append(issue(
                    "static",
                    "warning",
                    "Possible infinite loop",
                    "This `while True` loop has no `break`. It may run forever.",
                    getattr(node, "lineno", None),
                ))
        self.generic_visit(node)

    def visit_FunctionDef(self, node: ast.FunctionDef):
        # Detect unreachable statements after a return in same block (simple)
        for i, stmt in enumerate(node.body[:-1]):
            if isinstance(stmt, ast.Return):
                next_stmt = node.body[i + 1]
                self.issues.append(issue(
                    "static",
                    "warning",
                    "Unreachable code",
                    "Code after `return` will never execute.",
                    getattr(next_stmt, "lineno", None),
                ))
                break
        self.generic_visit(node)

    def visit_If(self, node: ast.If):
        # Detect always-true comparison like x == x (very basic heuristic)
        if isinstance(node.test, ast.Compare) and len(node.test.ops) == 1:
            op = node.test.ops[0]
            if isinstance(op, ast.Eq) and len(node.test.comparators) == 1:
                left = node.test.left
                right = node.test.comparators[0]
                if isinstance(left, ast.Name) and isinstance(right, ast.Name) and left.id == right.id:
                    self.issues.append(issue(
                        "static",
                        "info",
                        "Redundant condition",
                        f"`{left.id} == {right.id}` is always true (unless NaN-like cases, not in Python int/str).",
                        getattr(node, "lineno", None),
                    ))
        self.generic_visit(node)

def detect_off_by_one(tree: ast.AST) -> List[Dict[str, Any]]:
    """
    Detect pattern:
      for i in range(len(arr)):
          arr[i+1]
    """
    issues = []
    for node in ast.walk(tree):
        if isinstance(node, ast.For):
            # for i in range(len(arr))
            if isinstance(node.target, ast.Name) and isinstance(node.iter, ast.Call):
                it = node.iter
                if isinstance(it.func, ast.Name) and it.func.id == "range" and len(it.args) == 1:
                    arg = it.args[0]
                    if isinstance(arg, ast.Call) and isinstance(arg.func, ast.Name) and arg.func.id == "len" and len(arg.args) == 1:
                        arr_node = arg.args[0]
                        if isinstance(arr_node, ast.Name):
                            loop_var = node.target.id
                            arr_name = arr_node.id

                            # Search body for arr[i+1]
                            for inner in ast.walk(node):
                                if isinstance(inner, ast.Subscript) and isinstance(inner.value, ast.Name) and inner.value.id == arr_name:
                                    sl = inner.slice
                                    # Python 3.9+: slice directly is expr
                                    if isinstance(sl, ast.BinOp) and isinstance(sl.op, ast.Add):
                                        if isinstance(sl.left, ast.Name) and sl.left.id == loop_var:
                                            if isinstance(sl.right, ast.Constant) and sl.right.value == 1:
                                                issues.append(issue(
                                                    "static",
                                                    "warning",
                                                    "Possible off-by-one index",
                                                    f"Loop runs i=0..len({arr_name})-1 but access uses {arr_name}[i+1], which can go out of range when i=len({arr_name})-1.",
                                                    getattr(inner, "lineno", None),
                                                ))
    return issues

def main():
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw)
        code = payload.get("code", "")
    except Exception:
        print(json.dumps({"ok": False, "error": "Invalid JSON input"}))
        return

    result: Dict[str, Any] = {
        "ok": True,
        "syntax": {"valid": False, "errors": []},
        "issues": []
    }

    try:
        tree = ast.parse(code)
        result["syntax"]["valid"] = True
    except SyntaxError as e:
        result["syntax"]["valid"] = False
        result["syntax"]["errors"].append({
            "message": e.msg,
            "line": e.lineno,
            "col": e.offset
        })
        result["issues"].append(issue(
            "syntax",
            "error",
            "Syntax error",
            f"{e.msg} (line {e.lineno}, col {e.offset})",
            e.lineno
        ))
        print(json.dumps(result))
        return

    # Static checks
    visitor = StaticVisitor()
    visitor.visit(tree)
    result["issues"].extend(visitor.issues)
    result["issues"].extend(detect_off_by_one(tree))

    print(json.dumps(result))

if __name__ == "__main__":
    main()
