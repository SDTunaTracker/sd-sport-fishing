"""src/paddle/water.py reads the county app's own scripts for its action hashes and variables."""
from src.paddle import water as W

JS = '''
var VariablesRecord = ... this.attr("ShowDetails", "showDetailsVar", "ShowDetails", true, false, OS.Types.Boolean, function () { return false; }, false),
 this.attr("MapCenter", "mapCenterVar", "MapCenter", true, false, OS.Types.Text, function () { return "32.9345,-117.2619552"; }, false),
 this.attr("SiteIdAux", "siteIdAuxVar", "SiteIdAux", true, false, OS.Types.LongInteger, function () { return OS.DataTypes.LongInteger.defaultValue; }, false),
 this.attr("ZoomCurrent", "zoomCurrentVar", "ZoomCurrent", true, false, OS.Types.Integer, function () { return 0; }, false),
 this.attr("id", "idIn", "id", true, false, OS.Types.Text, function () { return ""; }, false),
 this.attr("GetClosures", "getClosuresAggr", "getClosuresAggr", true, true, OS.Types.Record, function () { return x; }, true)
return controller.callAggregateWithStartIndexAndClientVars("ScreenDataSetGetClosures", "screenservices/CoSD_Beach_Water_CW/MainFlow/HomeBlockNew/ScreenDataSetGetClosures", "abcDEF+12_x/yz9876543w", function (b) {
return controller.callDataAction("DataActionGetLastDateTime", "screenservices/CoSD_Beach_Water_CW/MainFlow/HomeBlockNew/DataActionGetLastDateTime", "Zz1Zz1Zz1Zz1Zz1Zz1Zz1w", function (b) {
'''


def test_reads_actions_and_variable_defaults():
    acts = W.actions(JS)
    assert acts["ScreenDataSetGetClosures"] == ("screenservices/CoSD_Beach_Water_CW/MainFlow/HomeBlockNew/ScreenDataSetGetClosures",
                                                "abcDEF+12_x/yz9876543w")
    assert "DataActionGetLastDateTime" in acts
    assert W.screen_defaults(JS) == {"ShowDetails": False, "MapCenter": "32.9345,-117.2619552", "SiteIdAux": "0",
                                     "ZoomCurrent": 0, "id": ""}


def test_finds_site_priorities_anywhere_in_a_payload():
    hits = []
    W.walk({"List": {"List": [{"Id": "121", "PriorityMax": 4}, {"Site": {"Id": "7"}, "PriorityMax": "1"}]}}, hits)
    assert len(hits) == 2 and W.PRIORITY[int(hits[0]["PriorityMax"])] == "closure"


def test_every_group_site_is_configured():
    for g in W.GROUPS.values():
        assert set(g["sites"]) <= set(W.SITES)
