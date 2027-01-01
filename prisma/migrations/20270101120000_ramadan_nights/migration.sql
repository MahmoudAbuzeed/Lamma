-- «فوازير لمّة»: a season's real first night, and each player's one answer a night.
CREATE TABLE "RiddleSeason" (
    "slug" TEXT NOT NULL,
    "firstNight" DATE NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RiddleSeason_pkey" PRIMARY KEY ("slug")
);

CREATE TABLE "RiddleAnswer" (
    "id" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "night" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "isCorrect" BOOLEAN NOT NULL,
    "points" INTEGER NOT NULL,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RiddleAnswer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RiddleAnswer_userId_season_night_key" ON "RiddleAnswer"("userId", "season", "night");

ALTER TABLE "RiddleAnswer" ADD CONSTRAINT "RiddleAnswer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
