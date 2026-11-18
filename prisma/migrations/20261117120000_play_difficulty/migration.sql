-- The level a play, match or AI pack was set up at (contracts/difficulty.md).
-- NULL rows predate v0.10 and mean MEDIUM.
ALTER TABLE "QuizPlay" ADD COLUMN "difficulty" "Difficulty";
ALTER TABLE "Match" ADD COLUMN "difficulty" "Difficulty";
ALTER TABLE "AiPack" ADD COLUMN "difficulty" "Difficulty";
