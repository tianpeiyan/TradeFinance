"""Fixtures for an individual release test file. The parent owns the service and cluster."""
import importlib.util
import inspect
import os
import sys
import unittest

from test_accounts import APP, connect, request, require


class ServiceCase(unittest.TestCase):
    owner: str
    request = staticmethod(request)


class DatabaseCase(unittest.TestCase):
    def setUp(self):
        self.db = self.enterContext(connect(os.environ["TF_DB_NAME"], APP))
        self.db.execute("SET search_path = pg_catalog, tf")


class Result(unittest.TestResult):
    passed = 0

    def addSuccess(self, test):
        super().addSuccess(test)
        self.passed += 1


def execute(path, cookie):
    case = ServiceCase if path.parent.name == "service" else DatabaseCase
    ServiceCase.owner = cookie
    # unittest looks up module-level fixtures in sys.modules. Each worker loads one file.
    spec = importlib.util.spec_from_file_location("release_tests", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    require(not hasattr(module, "load_tests"), "test filters are not allowed")
    suite = unittest.TestSuite()
    seen = set()
    for name, item in vars(module).items():
        require(not (name.startswith("test_") and inspect.isfunction(item)), "expected a test method")
        if not (isinstance(item, type) and issubclass(item, unittest.TestCase)
                and item.__module__ == spec.name and item not in seen):
            continue
        seen.add(item)
        require(issubclass(item, case), f"expected a {case.__name__}")
        # Discover every test method regardless of filters a module sets on unittest's loaders.
        for method, callback in inspect.getmembers(item, callable):
            if method.startswith("test"):
                require(not inspect.iscoroutinefunction(callback), "expected synchronous test")
                suite.addTest(item(method))
    count = suite.countTestCases()
    result = suite.run(Result())
    return {"file": str(path), "total": count, "passed": result.passed, "skipped": len(result.skipped),
            "ok": result.wasSuccessful() and not result.expectedFailures and result.testsRun == count}
