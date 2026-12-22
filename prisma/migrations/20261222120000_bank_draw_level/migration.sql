-- The level a player's open bank round was dealt for; null for a round of mixed levels.
ALTER TABLE "QuizBankProgress" ADD COLUMN "drawLevel" "Difficulty";
