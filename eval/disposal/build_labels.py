#!/usr/bin/env python3
"""Build rule-derived disposal ground truth from official guidance.

Gold labels are transcribed/derived ONLY from the four official sources
below (fetched 2026-12-27). This is NOT human labelling of photos and
NOT model output. gold_recyclable = accepted in that jurisdiction's
curbside recycling container/cart (Portland glass-only bin counts) for
the item AS PRESENTED (stated condition/size/preparation).
Route vocabulary = EcoVate DisposalRecommendation (src/lib/disposal.ts):
recycle / compost / general_waste / retail_drop_off /
specialist_collection / check_local_rules / unknown. Compost,
general waste and retail drop-off are distinct routes.
Where guidance excludes an item from recycling but states no route,
gold_route='check_local_rules' (derivation='exclusion_no_route_stated').
"""
import json, collections, pathlib

SOURCES = {
 "seattle": ("Seattle Public Utilities (seattle.gov)",
   "https://seattle.gov/utilities/your-services/collection-and-disposal/how-to-sort-at-home"),
 "bellevue": ("City of Bellevue (bellevuewa.gov)",
   "https://bellevuewa.gov/city-government/departments/utilities/manage-your-utility-services/solid-waste/for-residents"),
 "portland": ("City of Portland (portland.gov)",
   "https://beta.portland.gov/bps/garbage-recycling/documents/portland-residential-recycling-guide-poster-11x17/download"),
 "king-county": ("King County Solid Waste Division (kingcounty.gov)",
   "https://your.kingcounty.gov/dnrp/library/solid-waste/garbage-recycling/Recycling/recycling-compost-guide.pdf"),
}
# row: jurisdiction, item, physical_material, contamination,
#      gold_recyclable, gold_route, evidence, derivation
R = []
def add(j, item, mat, cond, rec, route, ev, der="explicit"):
    R.append((j, item, mat, cond, rec, route, ev, der))

# ---------------- Seattle ----------------
S="seattle"
for item,mat,ev in [
 ("newspaper, clean and dry","paper","Paper: newspaper, magazines, paperboard cereal boxes, and office paper"),
 ("magazine, clean and dry","paper","Paper: newspaper, magazines, paperboard cereal boxes, and office paper"),
 ("paperboard cereal box, empty clean dry","cardboard","Paper: newspaper, magazines, paperboard cereal boxes, and office paper"),
 ("office paper, clean and dry","paper","Paper: newspaper, magazines, paperboard cereal boxes, and office paper"),
 ("flattened cardboard box, clean, tape/labels left on","cardboard","flatten cardboard; Labels and tape are okay"),
 ("plastic milk jug, empty clean dry","plastic","Plastic containers, bottles, jug and tubs: milk jugs"),
 ("plastic soap bottle, empty clean dry","plastic","plastic soap bottles"),
 ("yogurt tub, empty clean dry","plastic","yogurt and sauce tubs"),
 ("sauce tub, empty clean dry","plastic","yogurt and sauce tubs"),
 ("aluminum can, empty clean dry","aluminum","aluminum cans, steel cans and clean foil trays"),
 ("steel can, empty clean dry","steel","aluminum cans, steel cans and clean foil trays"),
 ("clean foil tray","aluminum","aluminum cans, steel cans and clean foil trays"),
 ("glass bottle, empty clean dry","glass","Glass bottles and jars"),
 ("glass jar, empty clean dry","glass","Glass bottles and jars"),
]: add(S,item,mat,"clean",True,"recycle",ev)
for item,mat,cond,ev in [
 ("pizza box, food-soiled","cardboard","contaminated","Food soiled and shredded paper: pizza boxes"),
 ("napkin, food-soiled","paper","contaminated","Food soiled and shredded paper: pizza boxes, napkins"),
 ("paper towel, used","paper","contaminated","pizza boxes, napkins, paper towels"),
 ("greasy paper food wrapper","paper","contaminated","greasy food wrappers"),
 ("dirty plain paper plate (no shiny coating)","paper","contaminated","dirty plain paper plates; No plastic or shiny coating"),
 ("shredded paper, clean","paper","clean","Food soiled and shredded paper (compost section)"),
 ("approved compostable food packaging labelled 'Compostable'","bioplastic","clean","Approved compostable food packaging: it must say Compostable on it"),
]: add(S,item,mat,cond,False,"compost",ev)
for item,mat,cond,ev in [
 ("plastic bag, clean","plastic film","clean","Plastics bags, wraps & wrappers (garbage section)"),
 ("candy wrapper","mixed plastic","mixed_materials","candy wrappers (garbage section)"),
 ("frozen food bag","plastic film","clean","frozen food bags (garbage section)"),
 ("bubble envelope/mailer","mixed materials","mixed_materials","Bubble envelopes & mailers (garbage section)"),
 ("foam tray","polystyrene foam","clean","Foam: trays, instant food container, and foam blocks"),
 ("loose bottle cap (under 3 inches)","plastic","clean","loose bottle caps (garbage); items bigger than 3 inches"),
 ("broken dish","ceramic","clean","broken dishes (garbage section)"),
 ("dirty plastic food container, food residue inside","plastic","contaminated","dirty food containers (garbage section)"),
]: add(S,item,mat,cond,False,"general_waste",ev)
for item,ev in [
 ("drinking glass, clean","Glass bottles and jars: no drink glasses or window glass"),
 ("window glass pane, clean","Glass bottles and jars: no drink glasses or window glass"),
]: add(S,item,"glass","clean",False,"check_local_rules",ev,"exclusion_no_route_stated")
for item,mat,ev in [
 ("electronics (end of life)","electronics","Special item collections: Electronics; Do not put electronics in garbage"),
 ("household batteries","battery","Special item collections: Batteries & Fluorescent Light Bulbs"),
 ("fluorescent light bulb","fluorescent bulb","Special item collections: Batteries & Fluorescent Light Bulbs"),
 ("small propane canister (camp stove style)","metal canister","Special item collections: Small Propane Canisters"),
 ("household cleaners/chemicals","chemicals","Household hazardous waste: Cleaners & Chemicals"),
]: add(S,item,mat,"clean",False,"specialist_collection",ev)

# ---------------- Bellevue ----------------
B="bellevue"
for item,mat,ev in [
 ("aluminum can, clean empty dry","aluminum","Aluminum: Cans, clean foil, trays, pie tins, aluminum food containers"),
 ("clean aluminum foil","aluminum","Cans, clean foil, trays, pie tins"),
 ("aluminum pie tin, clean","aluminum","Cans, clean foil, trays, pie tins"),
 ("aluminum food container, clean empty dry","aluminum","aluminum food containers; all materials must be clean, empty and dry"),
 ("corrugated cardboard, flattened, 3x3 ft or smaller, clean","cardboard","All corrugated cardboard, 3x3 pieces or smaller. Flatten all boxes"),
 ("glass jar, rinsed, lid removed","glass","glass jars and bottles that are rinsed and have lids removed"),
 ("glass bottle, rinsed, lid removed","glass","glass jars and bottles that are rinsed and have lids removed"),
 ("colored paper, clean dry","paper","Paper: Colored paper, newsprint, magazines, phone books, catalogues"),
 ("catalogue, clean dry","paper","Paper: Colored paper, newsprint, magazines, phone books, catalogues"),
 ("empty paper coffee cup","poly-coated paper","Empty paper cups used for soda or coffee"),
 ("empty paper milk carton","poly-coated paper","empty paper food cartons used for milk, juice, soy, or soup"),
 ("empty paper soup carton","poly-coated paper","empty paper food cartons used for milk, juice, soy, or soup"),
 ("plastic cup, emptied and rinsed","plastic","Plastic Containers: Cups, tubs, bottles and jugs; empty and rinse"),
 ("plastic tub, emptied and rinsed","plastic","Cups, tubs, bottles and jugs; Please empty and rinse containers"),
 ("plastic bottle, emptied and rinsed","plastic","Cups, tubs, bottles and jugs; Please empty and rinse containers"),
 ("plastic jug, emptied and rinsed","plastic","Cups, tubs, bottles and jugs; Please empty and rinse containers"),
 ("plastic clamshell takeout container, emptied and rinsed","plastic","Includes clamshell takeout containers; empty and rinse"),
 ("plastic plant pot, clean","plastic","Includes ... plant pots"),
 ("rigid plastic item under 2 ft, clean","plastic","Plastic - Rigid: Rigid plastic items smaller than 2 ft"),
 ("scrap metal under 2 ft/60 lbs, free of wood/plastic/rubber","steel","All scrap metal less than 2 ft and 60 lbs free of contaminants"),
 ("tin food can, clean empty dry","tin","Tin Cans: Food and beverage tin cans"),
 ("tin lid 3 inches or bigger, clean","tin","tin lids 3 in or bigger"),
 ("plastic lid 3 inches or larger, clean","plastic","Plastic lids 3 in or larger"),
]: add(B,item,mat,"clean",True,"recycle",ev)
for item,mat,ev in [
 ("household batteries, bagged on top of recycling container","battery","Place batteries in separate clear sealed bags on top of recycling container"),
 ("fluorescent tube, wrapped and marked beside container","fluorescent tube","Wrap tubes in newspaper; place next to recycling container"),
 ("cooking oil sealed in labelled plastic jug beside container","cooking oil","Seal uncontaminated oil in clean screw-top jugs next to recycling container"),
 ("5-gallon rigid plastic bucket (over 2 ft)","plastic","larger items bigger than 2 ft: schedule pickup or drop-off center"),
]: add(B,item,mat,"clean",False,"specialist_collection",ev)
add(B,"aluminum food container with food residue, not cleaned","aluminum","contaminated",False,
    "check_local_rules","all materials must be clean, empty and dry","condition_requirement")
add(B,"plastic tub with food residue, not rinsed","plastic","contaminated",False,
    "check_local_rules","all materials must be clean, empty and dry; empty and rinse","condition_requirement")
add(B,"scrap metal with wood and plastic attached","steel","mixed_materials",False,
    "check_local_rules","scrap metal free of wood, plastic, rubber, and other contaminants","exclusion_no_route_stated")

# ---------------- Portland ----------------
P="portland"
for item,mat,cond,ev in [
 ("plastic bottle, cap screwed on, empty dry, 2x2 in or larger","plastic","clean","Plastic bottles (caps OK if screwed on); 2x2 in or larger, empty & dry"),
 ("plastic tub, empty dry, 2x2 in or larger","plastic","clean","tubs, buckets, and rigid plant pots; empty & dry"),
 ("rigid plastic plant pot, empty dry, 2x2 in or larger","plastic","clean","rigid plant pots; 2x2 in or larger, empty & dry"),
 ("flattened cardboard, clean dry","cardboard","clean","Flattened cardboard (recycle column)"),
 ("paper mail, clean dry","paper","clean","Paper, mail, magazines & non-metallic gift wrap"),
 ("food/beverage carton, cap removed, empty dry","poly-coated paper","clean","Food & beverage cartons, remove caps, empty & dry"),
 ("empty pizza delivery box, grease on cardboard, no food left","cardboard","contaminated","Empty pizza delivery boxes, grease OK (recycle column)"),
 ("metal food can, empty dry","steel","clean","Metal food & paint cans, empty & dry"),
 ("metal paint can, empty dry","steel","clean","Metal food & paint cans, empty & dry"),
 ("aerosol can, totally empty","steel","clean","Aerosol cans if totally empty"),
 ("scrap metal under 18 in and 10 lbs, clean","steel","clean","Scrap metal under 18 in & 10 lbs"),
 ("glass bottle, empty dry, in glass-only bin, no lid","glass","clean","Put in glass-only bin. Glass bottles & jars, empty & dry"),
 ("glass jar, empty dry, in glass-only bin, no lid","glass","clean","Glass bottles & jars, empty & dry; No lids, caps"),
]: add(P,item,mat,cond,True,"recycle",ev)
for item,mat,ev in [
 ("pizza delivery box, food-soiled with food left","cardboard","Food-soiled pizza delivery boxes (compost column)"),
 ("paper towel, food-soiled","paper","paper towels, and napkins (compost column)"),
 ("napkin, food-soiled","paper","paper towels, and napkins (compost column)"),
 ("used paper coffee filter","paper","Paper coffee filters & tea bags (compost column)"),
]: add(P,item,mat,"contaminated",False,"compost",ev)
for item,mat,cond,ev in [
 ("plastic bag","plastic film","clean","Plastic bags, stretchy plastic (garbage column); No plastic bags in cart"),
 ("stretchy plastic wrap","plastic film","clean","Plastic bags, stretchy plastic (garbage column)"),
 ("plastic padded mailer","mixed materials","mixed_materials","plastic padded mailers (garbage column)"),
 ("item labelled 'biodegradable' (not compostable-certified)","bioplastic","clean","items labeled biodegradable (garbage column)"),
 ("garden hose","rubber","mixed_materials","hoses, cords, chains, & wire (garbage column)"),
 ("to-go container (paper/plastic/compostable)","mixed materials","mixed_materials","To-go containers, cutlery, cups, lids & straws (garbage)"),
 ("plastic cutlery","plastic","clean","To-go containers, cutlery, cups, lids & straws (garbage)"),
 ("to-go cup with lid and straw","mixed materials","mixed_materials","cups, lids & straws (paper, plastic & compostable) garbage"),
 ("frozen food box, coated cardboard, empty","cardboard","mixed_materials","Frozen food boxes (garbage column)"),
 ("broken glass, bagged","glass","clean","Bag ... broken glass (garbage); No broken glass in glass bin"),
]: add(P,item,mat,cond,False,"general_waste",ev)
add(P,"shredded paper, clean","paper","clean",False,"check_local_rules",
    "No plastic bags, electronics, shredded paper, glass in the recycling cart","exclusion_no_route_stated")
add(P,"ceramic mug, clean","ceramic","clean",False,"check_local_rules",
    "No lids, caps, ceramics, lightbulbs, broken glass (glass bin)","exclusion_no_route_stated")
for item,mat,ev in [
 ("household batteries, taped, sealed 1-quart bag on top of glass bin","battery","Batteries: sealed 1-quart bag; Place bag on top of glass"),
 ("motor oil in leak-proof jug with cap beside bins","motor oil","Motor Oil: leak-proof clear plastic jug with cap next to bins"),
 ("television/computer, end of life","electronics","No TVs, computers, batteries in garbage; Other Waste guidance"),
]: add(P,item,mat,"clean",False,"specialist_collection",ev,
        "explicit" if mat!="electronics" else "exclusion_no_route_stated")

# ---------------- King County ----------------
K="king-county"
for item,mat,ev in [
 ("plastic bottle, cap kept on, empty clean dry","plastic","Only empty, clean and dry items; Keep plastic caps on bottles"),
 ("loose plastic lid 3 inches or wider, clean","plastic","Loose lids must be 3 inches or wider"),
 ("glass bottle, cap/lid removed, empty clean dry","glass","Remove caps and lids from glass bottles and containers"),
 ("cardboard box flattened within 3x3x3 ft limit, clean","cardboard","Cardboard limit 3 ft x 3 ft x 3 ft; Flatten boxes"),
]: add(K,item,mat,"clean",True,"recycle",ev)
for item,mat,ev in [
 ("food-soiled cardboard, no shiny surface","cardboard","Compostable and soiled paper: Food-soiled cardboard/paper (no shiny surface)"),
 ("food-soiled paper, no shiny surface","paper","Food-soiled cardboard/paper (no shiny surface)"),
]: add(K,item,mat,"contaminated",False,"compost",ev)
for item,mat,ev in [
 ("styrofoam container","polystyrene foam","Non-recyclable plastic: Styrofoam"),
 ("produce sticker","mixed plastic","Non-recyclable plastic: produce stickers"),
 ("diapers and pet waste, bagged","mixed materials","Diapers and pet waste (garbage column); no pet waste in compost"),
]: add(K,item,mat,"mixed_materials" if "diapers" in item else "clean",False,"general_waste",ev)
for item,mat,ev in [
 ("plastic bag, clean, taken to retail drop-off","plastic film","bring to a retail dropoff location for recycling, such as a grocery store"),
 ("plastic wrap, clean, taken to retail drop-off","plastic film","Plastic bags and plastic wrap: retail dropoff"),
]: add(K,item,mat,"clean",False,"retail_drop_off",ev)
for item,mat,ev in [
 ("unusable computer/monitor/television","electronics","recycled at E-Cycle Washington locations"),
 ("household batteries / hazardous products","battery","Take batteries to a Household Hazardous Waste collection site"),
 ("fluorescent light bulb","fluorescent bulb","Take fluorescent lights to a LightRecycle Washington collection site"),
 ("medical sharps in hard rigid container","sharps","take them to a King County Transfer Station for free disposal"),
 ("unusable appliance / large furniture","appliance","dropped off at many King County transfer stations"),
]: add(K,item,mat,"clean",False,"specialist_collection",ev)
add(K,"aerosol can, completely emptied","steel","clean",None,"check_local_rules",
    "may be recycled at a scrap metal facility or disposed of in the garbage")
add(K,"loose plastic lid under 3 inches, clean","plastic","clean",False,"check_local_rules",
    "Loose lids must be 3 inches or wider","exclusion_no_route_stated")
add(K,"clean recyclables sealed inside a plastic bag","mixed materials","mixed_materials",False,
    "check_local_rules","Do not bag recyclables","condition_requirement")

out = pathlib.Path(__file__).parent / "labels.jsonl"
rows=[]
for i,(j,item,mat,cond,rec,route,ev,der) in enumerate(R,1):
    pub,url = SOURCES[j]
    rows.append({
      "id": f"{j}-{i:03d}", "jurisdiction": j, "item": item,
      "physical_material": mat, "contamination": cond,
      "gold_recyclable": rec, "gold_route": route,
      "labeller": "rule-derived from official guidance (not human-labelled photos, not model output)",
      "labelled_at": "2026-12-27",
      "source_publisher": pub, "source_url": url,
      "source_evidence": ev, "derivation": der,
    })
out.write_text("\n".join(json.dumps(r) for r in rows)+"\n")
print("n",len(rows))
print("route",dict(collections.Counter(r["gold_route"] for r in rows)))
print("jurisdiction",dict(collections.Counter(r["jurisdiction"] for r in rows)))
print("recyclable",dict(collections.Counter(str(r["gold_recyclable"]) for r in rows)))
print("condition",dict(collections.Counter(r["contamination"] for r in rows)))
print("derivation",dict(collections.Counter(r["derivation"] for r in rows)))
