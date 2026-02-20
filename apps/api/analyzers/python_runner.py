# apps/api/analyzers/python_runner.py
import json, sys, io, traceback

def main():
    payload = sys.stdin.read()
    data = json.loads(payload or "{}")
    code = data.get("code", "")

    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()

    try:
        # capture prints
        sys_stdout = sys.stdout
        sys_stderr = sys.stderr
        sys.stdout = stdout_buf
        sys.stderr = stderr_buf

        # execute in restricted globals (basic)
        safe_globals = {"__name__": "__main__"}
        exec(code, safe_globals, {})

        exit_code = 0
    except Exception:
        traceback.print_exc(file=stderr_buf)
        exit_code = 1
    finally:
        # restore
        sys.stdout = sys_stdout
        sys.stderr = sys_stderr

    out = {
        "stdout": stdout_buf.getvalue(),
        "stderr": stderr_buf.getvalue(),
        "exitCode": exit_code
    }
    print(json.dumps(out))

if __name__ == "__main__":
    main()
