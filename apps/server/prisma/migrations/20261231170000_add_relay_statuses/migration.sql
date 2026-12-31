-- CreateTable
CREATE TABLE "relay_statuses" (
    "url" TEXT NOT NULL,
    "online" BOOLEAN NOT NULL,
    "requires_auth" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "last_check" TIMESTAMP(3) NOT NULL,
    "last_online" TIMESTAMP(3),

    CONSTRAINT "relay_statuses_pkey" PRIMARY KEY ("url")
);
