"""Deterministic daily Sudoku & brainteaser generator."""

from __future__ import annotations

import datetime as dt
import random
from dataclasses import dataclass


@dataclass
class DailySudoku:
    grid: list[list[int]]       # 0 = blank cell
    solution: list[list[int]]   # Full 9x9 solution
    difficulty: str


@dataclass
class Brainteaser:
    question: str
    answer: str


@dataclass
class WordScrambleItem:
    scrambled: str
    hint: str
    answer: str


@dataclass
class TriviaItem:
    question: str
    answer: str


@dataclass
class NumberPuzzle:
    sequence: str
    answer: str


# Themed Leisure Packs: each day gets one cohesive theme with zero overlapping answers
THEMED_LEISURE: list[dict[str, object]] = [
    {
        "theme": "Silicon & Engineering",
        "scrambles": [
            ("PLASMA", "Ionized gas used in wafer etching"),
            ("PHOTON", "Single packet of light in EUV"),
            ("CRYSTAL", "Ordered atomic lattice in a wafer"),
            ("CATALYST", "Speeds a reaction without being consumed"),
            ("POLYMER", "Long-chain molecule in photoresists"),
        ],
        "trivia": [
            ("What element sits directly below silicon on the periodic table?", "Germanium (atomic number 32)."),
            ("What wavelength of light do modern EUV lithography scanners use?", "13.5 nanometers."),
            ("Which country manufactures the vast majority of the world's EUV machines?", "The Netherlands (ASML)."),
        ],
    },
    {
        "theme": "India & Deccan Heritage",
        "scrambles": [
            ("TURMERIC", "Golden spice Sangli is famous for"),
            ("MONSOON", "Seasonal winds that nourish the Deccan"),
            ("SAFFRON", "Crimson spice harvested in Kashmir"),
            ("AJANTA", "Ancient rock-cut Buddhist cave monuments"),
            ("KONKAN", "Scenic western coastal belt of Maharashtra"),
        ],
        "trivia": [
            ("Which river flows right past Sangli city?", "The Krishna River."),
            ("In what year did ISRO's Chandrayaan-3 land near the lunar south pole?", "2023 (August 23, 2023)."),
            ("What is the highest mountain peak located entirely within India?", "Nanda Devi (7,816 m)."),
        ],
    },
    {
        "theme": "Cosmos & Discovery",
        "scrambles": [
            ("NEBULA", "Giant interstellar cloud of gas and dust"),
            ("ORBITAL", "Curved path around a star or planet"),
            ("QUASAR", "Ultra-bright active galactic nucleus"),
            ("ECLIPSE", "Celestial alignment casting a shadow"),
            ("GRAVITY", "Force that shapes galaxies and tides"),
        ],
        "trivia": [
            ("Which planet has the shortest day in our Solar System?", "Jupiter — it rotates once in under 10 hours."),
            ("Roughly how long does sunlight take to travel from the Sun to Earth?", "About 8 minutes and 20 seconds."),
            ("Which moon of Saturn shoots plumes of subsurface water into space?", "Enceladus."),
        ],
    },
    {
        "theme": "Markets & Strategy",
        "scrambles": [
            ("DIVIDEND", "Shareholder payout from company profits"),
            ("COMPOUND", "Interest earning interest over time"),
            ("EQUITY", "Ownership stake in a business"),
            ("LEDGER", "Principal record of financial accounts"),
            ("HEDGING", "Strategy to offset market risk"),
        ],
        "trivia": [
            ("What does 'P/E ratio' stand for in stock investing?", "Price-to-Earnings ratio."),
            ("Which stock index tracks 500 of the largest U.S. public companies?", "The S&P 500."),
            ("What is the oldest stock exchange in Asia?", "Bombay Stock Exchange (BSE), founded in 1875."),
        ],
    },
    {
        "theme": "Chemistry & Materials",
        "scrambles": [
            ("ISOTOPE", "Atom variant with different neutron count"),
            ("VALENCE", "Outermost electrons that form bonds"),
            ("OSMOSIS", "Solvent flow across a semipermeable membrane"),
            ("ALLOYED", "Blended from two or more metals"),
            ("ENTROPY", "Measure of disorder in a system"),
        ],
        "trivia": [
            ("What is the only metal that is liquid at standard room temperature?", "Mercury."),
            ("Which gas makes up roughly 78% of Earth's atmosphere?", "Nitrogen."),
            ("What super-thin form of carbon is a single atomic layer arranged in hexagons?", "Graphene."),
        ],
    },
    {
        "theme": "Coffee, Logic & Everyday Wit",
        "scrambles": [
            ("ESPRESSO", "Concentrated morning fuel"),
            ("COMPASS", "Pointer to magnetic north"),
            ("HORIZON", "Where sky meets earth"),
            ("PARADOX", "Statement that seems to contradict itself"),
            ("ALMANAC", "Annual handbook of facts and forecasts"),
        ],
        "trivia": [
            ("Which Indian mathematician's birthday (Dec 22) is National Mathematics Day?", "Srinivasa Ramanujan."),
            ("Which country produces the most coffee in the world?", "Brazil."),
            ("How many squares are on a standard chessboard?", "64 squares (8 × 8)."),
        ],
    },
]

NUMBER_PUZZLES: list[tuple[str, str]] = [
    ("2, 6, 12, 20, 30, ?", "42 (differences increase by 2: +4, +6, +8, +10, +12)"),
    ("1, 1, 2, 3, 5, 8, 13, ?", "21 (Fibonacci sequence)"),
    ("3, 9, 27, 81, ?", "243 (each term × 3)"),
    ("5, 11, 23, 47, ?", "95 (each term × 2 + 1)"),
    ("100, 96, 88, 76, 60, ?", "40 (subtract 4, 8, 12, 16, 20)"),
    ("1, 4, 9, 16, 25, 36, ?", "49 (perfect squares)"),
    ("2, 3, 5, 7, 11, 13, ?", "17 (prime numbers)"),
    ("4, 7, 13, 25, 49, ?", "97 (each term × 2 - 1)"),
]


# Curated collection of clever brainteasers (used as fallback or alongside AI)
BRAINTEASERS: list[tuple[str, str]] = [
    (
        "A clock shows 3:15. What is the exact angle between the hour hand and the minute hand?",
        "7.5 degrees. At 3:15, the minute hand is at 90°, while the hour hand has moved a quarter of the way from 3 to 4 (97.5°).",
    ),
    (
        "You have a 3-liter jug, a 5-liter jug, and unlimited water. How do you measure exactly 4 liters?",
        "Fill the 5L jug, pour into the 3L (leaving 2L in 5L). Empty 3L, pour the 2L into 3L. Fill 5L again and top off 3L (1L fits), leaving exactly 4L in the 5L jug.",
    ),
    (
        "Three light switches outside a closed room control three bulbs inside. You may enter the room only once. How do you match each switch to its bulb?",
        "Turn switch 1 on for 5 minutes, then turn it off and turn switch 2 on. Enter: the lit bulb is #2, the warm unlit bulb is #1, and the cool unlit bulb is #3.",
    ),
    (
        "What 5-letter word becomes shorter when you add two letters to it?",
        "Short (adding 'er' makes it 'shorter').",
    ),
    (
        "A lily pad doubles in size every day. If it takes 48 days to cover an entire pond, on which day was the pond half covered?",
        "Day 47 — because it doubles on the very next day.",
    ),
    (
        "I speak without a mouth and hear without ears. I have no body, yet I come alive with wind. What am I?",
        "An echo.",
    ),
    (
        "Two fathers and two sons go fishing. Each catches one fish, yet they bring home only three fish. How?",
        "There are only three people: a grandfather, his son, and his grandson.",
    ),
    (
        "You are running a race and overtake the person in second place. What place are you in now?",
        "Second place — you took their spot, not first place.",
    ),
    (
        "What has cities, but no houses; mountains, but no trees; and water, but no fish?",
        "A map.",
    ),
    (
        "A snail climbs 3 feet up a 10-foot wall each day and slips back 2 feet each night. On which day does it reach the top?",
        "Day 8. After 7 full days it is at 7 feet; on Day 8 it climbs 3 feet and reaches 10 feet before nightfall.",
    ),
    (
        "How many times can you subtract 10 from 100?",
        "Once — after that you are subtracting 10 from 90, 80, and so on.",
    ),
    (
        "Forward I am heavy, backward I am not. What am I?",
        "The word 'ton' (backward: 'not').",
    ),
]


def _generate_solved_board(rng: random.Random) -> list[list[int]]:
    """Generate a valid random 9x9 solved Sudoku board using pattern + shuffles."""
    base = 3
    side = base * base

    def pattern(r: int, c: int) -> int:
        return (base * (r % base) + r // base + c) % side

    def shuffle(seq: list[int]) -> list[int]:
        out = list(seq)
        rng.shuffle(out)
        return out

    r_base = range(base)
    rows = [g * base + r for g in shuffle(list(r_base)) for r in shuffle(list(r_base))]
    cols = [g * base + c for g in shuffle(list(r_base)) for c in shuffle(list(r_base))]
    nums = shuffle(list(range(1, side + 1)))

    return [[nums[pattern(r, c)] for c in cols] for r in rows]


def _count_solutions(board: list[list[int]], limit: int = 2) -> int:
    """Backtracking solver that stops as soon as `limit` solutions are found."""
    best_cell: tuple[int, int] | None = None
    best_candidates: set[int] | None = None

    for r in range(9):
        for c in range(9):
            if board[r][c] == 0:
                used = set(board[r])
                used.update(board[i][c] for i in range(9))
                br, bc = 3 * (r // 3), 3 * (c // 3)
                for i in range(br, br + 3):
                    for j in range(bc, bc + 3):
                        used.add(board[i][j])
                cands = set(range(1, 10)) - used
                if not cands:
                    return 0
                if best_candidates is None or len(cands) < len(best_candidates):
                    best_candidates = cands
                    best_cell = (r, c)
                    if len(cands) == 1:
                        break
        if best_candidates is not None and len(best_candidates) == 1:
            break

    if best_cell is None:
        return 1

    r, c = best_cell
    total = 0
    for val in best_candidates or ():
        board[r][c] = val
        total += _count_solutions(board, limit - total)
        board[r][c] = 0
        if total >= limit:
            break
    return total


def generate_daily_sudoku(target_date: dt.date, difficulty: str = "medium") -> DailySudoku:
    """Generate a deterministic, uniquely solvable Sudoku for `target_date`."""
    seed = int(target_date.strftime("%Y%m%d")) * 31 + hash(difficulty) % 997
    rng = random.Random(seed)
    solution = _generate_solved_board(rng)
    grid = [row[:] for row in solution]

    target_blanks = {"easy": 38, "medium": 46, "hard": 53}.get(difficulty.lower(), 46)
    cells = [(r, c) for r in range(9) for c in range(9)]
    rng.shuffle(cells)

    removed = 0
    for r, c in cells:
        if removed >= target_blanks:
            break
        backup = grid[r][c]
        grid[r][c] = 0
        test_copy = [row[:] for row in grid]
        if _count_solutions(test_copy, limit=2) == 1:
            removed += 1
        else:
            grid[r][c] = backup

    return DailySudoku(grid=grid, solution=solution, difficulty=difficulty.capitalize())


def get_daily_brainteaser(target_date: dt.date) -> Brainteaser:
    idx = target_date.toordinal() % len(BRAINTEASERS)
    q, a = BRAINTEASERS[idx]
    return Brainteaser(question=q, answer=a)


def get_daily_leisure_theme(target_date: dt.date) -> dict[str, object]:
    """Select one cohesive daily theme for the Leisure Desk."""
    return THEMED_LEISURE[target_date.toordinal() % len(THEMED_LEISURE)]


def get_daily_word_scramble(target_date: dt.date, count: int = 5) -> list[WordScrambleItem]:
    pack = get_daily_leisure_theme(target_date)
    rng = random.Random(int(target_date.strftime("%Y%m%d")) + 77)
    raw_items: list[tuple[str, str]] = list(pack["scrambles"])  # type: ignore[arg-type]
    out: list[WordScrambleItem] = []
    for word, hint in raw_items[:count]:
        letters = list(word)
        for _ in range(8):
            rng.shuffle(letters)
            if "".join(letters) != word:
                break
        out.append(WordScrambleItem(scrambled="".join(letters), hint=hint, answer=word))
    return out


def get_daily_trivia(target_date: dt.date, count: int = 3) -> list[TriviaItem]:
    pack = get_daily_leisure_theme(target_date)
    raw_items: list[tuple[str, str]] = list(pack["trivia"])  # type: ignore[arg-type]
    return [TriviaItem(question=q, answer=a) for q, a in raw_items[:count]]


def get_fallback_trivia_pool(target_date: dt.date) -> list[TriviaItem]:
    """Extra trivia from other themes in case the Editor-in-Chief swaps out a duplicate."""
    cur_idx = target_date.toordinal() % len(THEMED_LEISURE)
    extras: list[TriviaItem] = []
    for i, pack in enumerate(THEMED_LEISURE):
        if i == cur_idx:
            continue
        for q, a in pack["trivia"]:  # type: ignore[union-attr]
            extras.append(TriviaItem(question=q, answer=a))
    return extras


def get_daily_number_puzzles(target_date: dt.date, count: int = 2) -> list[NumberPuzzle]:
    rng = random.Random(int(target_date.strftime("%Y%m%d")) + 257)
    chosen = rng.sample(NUMBER_PUZZLES, k=min(count, len(NUMBER_PUZZLES)))
    return [NumberPuzzle(sequence=s, answer=a) for s, a in chosen]


def get_daily_leisure_mode(target_date: dt.date) -> tuple[str, str]:
    """Rotate Page 2's bottom-50% leisure format by day of week so it stays fresh."""
    wd = target_date.weekday()  # 0=Mon .. 6=Sun
    modes = {
        0: ("story_sudoku", "Monday Edition: Story, Sudoku & Laughs"),
        1: ("wordplay_trivia", "Tuesday Edition: Story, Word Scramble & Trivia"),
        2: ("logic_sudoku", "Wednesday Edition: Sudoku, Number Logic & Brainteaser"),
        3: ("story_sudoku", "Thursday Edition: Story, Sudoku & Laughs"),
        4: ("wordplay_trivia", "Friday Edition: Story, Word Scramble & Trivia"),
        5: ("logic_sudoku", "Saturday Edition: Sudoku, Number Logic & Brainteaser"),
        6: ("story_sudoku", "Sunday Edition: Coffee Story, Sudoku & Wit"),
    }
    return modes[wd]
