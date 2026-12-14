// Rules the SERVER enforces. The website checks the same rules for convenience, but only these ones count.
export const STATES = ["Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa","Benue","Borno","Cross River","Delta","Ebonyi","Edo","Ekiti","Enugu","FCT (Abuja)","Gombe","Imo","Jigawa","Kaduna","Kano","Katsina","Kebbi","Kogi","Kwara","Lagos","Nasarawa","Niger","Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto","Taraba","Yobe","Zamfara"];
export const CATS = ["Cakes", "Pastries", "Custards", "Lifestyle"];
export const clean = (v, n = 200) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, n);
export const normPhone = v => { const d = String(v).replace(/[\s\-().]/g, ""); const n = /^\+?234/.test(d) ? "0" + d.replace(/^\+?234/, "").replace(/^0+/, "") : d; return /^0[789][01]\d{8}$/.test(n) ? n : ""; };
export const today = () => new Date(Date.now() + 3600e3).toISOString().slice(0, 10); // Nigeria time (UTC+1)
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const isEmail = v => EMAIL.test(v);
export function checkCustomer(b) {
  const v = {name: clean(b.name, 80), phone: normPhone(b.phone ?? ""), email: clean(b.email, 120), address: clean(b.address, 200), state: clean(b.state, 40), date: clean(b.date, 10)}, err = {};
  if (v.name.length < 2 || !/[A-Za-z]/.test(v.name)) err.name = "Enter your full name.";
  if (!v.phone) err.phone = "Enter a valid Nigerian mobile number.";
  if (v.email && !isEmail(v.email)) err.email = "Enter a valid email address.";
  if (v.address.length < 12 || v.address.split(" ").length < 3) err.address = "Enter the full delivery address.";
  if (!STATES.includes(v.state)) err.state = "Select the delivery state.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || v.date < today()) err.date = "Choose a date from today onwards.";
  return Object.keys(err).length ? {err} : {v};
}
