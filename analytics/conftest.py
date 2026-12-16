import sys
from pathlib import Path

# The chart engine is the pie_trader package in the repository root.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
