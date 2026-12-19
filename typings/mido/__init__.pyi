# mido ships no types. This covers only the parts deluge_tools and its tests use.
from pathlib import Path

class BaseMessage:
    type: str
    time: int

class Message(BaseMessage):
    channel: int
    note: int
    velocity: int
    def __init__(
        self, type: str, *, note: int = ..., velocity: int = ..., time: int = ..., channel: int = ...
    ) -> None: ...

class MetaMessage(BaseMessage):
    tempo: int
    def __init__(self, type: str, *, tempo: int = ..., name: str = ..., time: int = ...) -> None: ...

class MidiTrack(list[Message | MetaMessage]): ...

class MidiFile:
    tracks: list[MidiTrack]
    ticks_per_beat: int
    def __init__(
        self, filename: str | Path | None = None, *, type: int = ..., ticks_per_beat: int = ...
    ) -> None: ...
    def save(self, filename: str | Path) -> None: ...

def tempo2bpm(tempo: int) -> float: ...
def bpm2tempo(bpm: float) -> int: ...
