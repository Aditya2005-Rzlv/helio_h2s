"""Run the onnxruntime-genai model builder on a config whose rope_scaling is null."""
import os, runpy, sys
import onnxruntime_genai.models as m

root = os.path.dirname(m.__file__)
sys.path.insert(0, root)  # the builder imports its siblings as top-level modules
from builders import base

_orig = base.Model.make_config_init
def make_config_init(self, config, *a, **k):
    if getattr(config, "rope_scaling", {}) is None:
        config.__dict__.pop("rope_scaling", None)
        if getattr(config, "rope_scaling", {}) is None:
            config.rope_scaling = {}
    return _orig(self, config, *a, **k)
base.Model.make_config_init = make_config_init
runpy.run_path(os.path.join(root, "builder.py"), run_name="__main__")
