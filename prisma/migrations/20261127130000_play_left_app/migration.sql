-- A solo play during which the app went to the background while a question was open.
ALTER TABLE "QuizPlay" ADD COLUMN "leftApp" BOOLEAN NOT NULL DEFAULT false;
