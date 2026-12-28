"""Use the benchmark-only streaming input with the unchanged rule f evaluator."""
from collections import defaultdict
from driver import Driver, CONFIG


class StreamDriver(Driver):
    def __init__(self, executable):
        super().__init__(executable)
        self.groups = defaultdict(list)
        self.texts = 0
        self.tokens = 0

    def call(self, op, **kwargs):
        if op == "reset":
            self.groups.clear()
            self.texts = self.tokens = 0
            return super().call("stream_begin", language=kwargs["language"], cleaningConfig=CONFIG)
        if op == "text":
            n = super().call("stream_text", **kwargs)
            path = kwargs["path"]
            group = path.split("/")[0] if "/" in path else ""
            self.groups[group].append(self.texts)
            self.texts += 1
            self.tokens += n
            return None
        return super().call(op, **kwargs)

    def build(self, signature="synthetic"):
        ready = super().call("stream_finish")
        assert ready == {"texts": self.texts, "tokens": self.tokens}
        return ready

    def command(self, name, **kwargs):
        if name == "query_document_groups_command":
            return [{"name": k, "documentIds": v} for k, v in sorted(self.groups.items())]
        if name == "benchmark_keyness_f":
            return super().call("stream_measure", **kwargs)
        raise ValueError(f"Not a streaming benchmark command: {name}")
