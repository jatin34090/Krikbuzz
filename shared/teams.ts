import type { Team } from "./types";

// Invented teams and players: the match is simulated, so no real player is given made-up figures.
export const MUM: Team = {
  code: "MUM", name: "Mumbai Mariners",
  players: ["Aarav Kulkarni", "Dev Salvi", "Rohan Merchant", "Ishaan Naik", "Kabir Shetty", "Arjun Gawde", "Vihaan Pereira", "Yash Tambe", "Nikhil Sawant", "Farhan Qureshi", "Omkar Jadhav"],
};
export const CHE: Team = {
  code: "CHE", name: "Chennai Cyclones",
  players: ["Karthik Raman", "Surya Venkat", "Pranav Iyer", "Adithya Bala", "Manoj Selvan", "Vikram Anand", "Harish Mohan", "Ashwath Kumaran", "Dinesh Pandi", "Naveen Joseph", "Bharath Murugan"],
};
export const DEL: Team = {
  code: "DEL", name: "Delhi Dynamos",
  players: ["Aditya Khanna", "Raghav Bhatia", "Samar Ahuja", "Kunal Chopra", "Tushar Negi", "Mohit Rawat", "Lakshay Dagar", "Armaan Gill", "Zaid Siddiqui", "Parth Tyagi", "Gurnoor Bedi"],
};
export const KOL: Team = {
  code: "KOL", name: "Kolkata Comets",
  players: ["Sourav Lahiri", "Anirban Dutta", "Ritwik Sen", "Debjit Pal", "Arnab Ghoshal", "Imran Mollah", "Soham Mitra", "Tanmoy Kundu", "Abir Chatterjee", "Subho Biswas", "Joy Mondal"],
};

export const SEED_MATCHES = [
  { id: "demo", name: "Mumbai Mariners vs Chennai Cyclones", venue: "Marine Drive Oval, Mumbai", home: MUM, away: CHE, loop: true, status: "live" as const },
  { id: "derby", name: "Delhi Dynamos vs Kolkata Comets", venue: "Yamuna Park, Delhi", home: DEL, away: KOL, loop: false, status: "upcoming" as const },
];
