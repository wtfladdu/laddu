import importlib.machinery
import importlib.util
import json
import os
import tempfile
import unittest
from types import SimpleNamespace


def load_ms():
    loader = importlib.machinery.SourceFileLoader("ms_runtime", os.path.join(os.path.dirname(__file__), "ms"))
    spec = importlib.util.spec_from_loader("ms_runtime", loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


ms = load_ms()


class WorkbookTests(unittest.TestCase):
    def test_append_copies_the_established_row_and_verifies_the_master(self):
        calls = []
        sheets = {"value": [{"id": "sheet-1", "name": "Call Log", "position": 0}]}
        source = {
            "values": [["old", "=SUM(B1:B1)", "keep"]],
            "formulas": [["", "=SUM(B1:B1)", ""]],
            "format": {"rowHeight": 24, "borders": {"EdgeBottom": {"style": "Continuous"}}},
            "dataValidation": {"rule": {"list": {"inCellDropDown": True}}},
        }
        after = {
            "values": [["new", "=SUM(B1:B1)", "keep"], ["new 2", "=SUM(B2:B2)", "keep 2"]],
            "formulas": [["", "=SUM(B1:B1)", ""], ["", "=SUM(B2:B2)", ""]],
            "format": source["format"],
            "dataValidation": source["dataValidation"],
        }
        used_calls = 0

        def fake_graph(method, path, body=None, headers=None, **kwargs):
            calls.append((method, path, body, headers))
            if path.endswith("createSession"):
                return {"id": "session-1"}
            if path.endswith("worksheets?$select=id,name,position,visibility"):
                return sheets
            if path.endswith("usedRange(valuesOnly=false)"):
                nonlocal used_calls
                used_calls += 1
                return {"address": "Call Log!A1:C1" if used_calls == 1 else "Call Log!A1:C3", "rowCount": 1 if used_calls == 1 else 3}
            if method == "GET" and "$select=values,formulas,format,dataValidation" in path:
                return source if "A1%3AC1" in path else after
            if path.endswith("closeSession"):
                return {}
            if method == "POST" and path.endswith("copyFrom"):
                return {}
            if method == "PATCH":
                return {}
            raise AssertionError(path)

        original = ms.graph
        ms.graph = fake_graph
        try:
            result = ms.workbook_append({"item": "drives/d1/items/w1", "worksheet": "Call Log", "rows": [["new", "ignored", "keep"], ["new 2", "ignored", "keep 2"]]})
        finally:
            ms.graph = original
        self.assertIn("appended 2 rows and verified 3 total rows", result)
        patch_calls = [call for call in calls if call[0] == "PATCH"]
        self.assertEqual(len(patch_calls), 2)
        self.assertEqual(patch_calls[0][2], {"values": [["new"], ["new 2"]]})
        self.assertEqual(patch_calls[1][2], {"values": [["keep"], ["keep 2"]]})
        self.assertTrue(any(call[1].endswith("copyFrom") for call in calls))
        self.assertTrue(any(call[1].endswith("closeSession") for call in calls))

    def test_locked_append_is_preserved_as_a_retry_file(self):
        with tempfile.TemporaryDirectory() as directory:
            original_dir = ms.QUEUE_DIR
            original_append = ms.workbook_append
            ms.QUEUE_DIR = directory
            ms.workbook_append = lambda payload: (_ for _ in ()).throw(ms.BotError(423, "locked"))
            try:
                with tempfile.NamedTemporaryFile("w", suffix=".json") as rows:
                    json.dump([["lead"]], rows)
                    rows.flush()
                    args = SimpleNamespace(action="append", target="workbook.xlsx", worksheet="Call Log",
                                           rows_file=rows.name, drive=None)
                    with self.assertRaises(SystemExit) as failure:
                        ms.workbook(args)
                self.assertIn("prepared rows are preserved", str(failure.exception))
                queue_files = os.listdir(directory)
                self.assertEqual(len(queue_files), 1)
                with open(os.path.join(directory, queue_files[0]), encoding="utf-8") as queued:
                    self.assertEqual(json.load(queued)["worksheet"], "Call Log")
            finally:
                ms.QUEUE_DIR = original_dir
                ms.workbook_append = original_append


if __name__ == "__main__":
    unittest.main()
